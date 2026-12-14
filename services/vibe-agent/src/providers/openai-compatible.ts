/*
 *  Copyright (C) 2026 Tarik Khairalla (khairalla-code)
 *   https://khairalla-code.com | https://github.com/tKhaira11a/wp-next-app-complete-.git
 *
 *  This program is free software: you can redistribute it and/or modify it under the terms of the GNU General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version.
 *
 *  This program is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the GNU General Public License for more details.
 *
 *  You should have received a copy of the GNU General Public License along with this program. If not, see <https://www.gnu.org/licenses/>.
 *
 */

import { stripThinking, ThinkStreamFilter } from "./think-filter.ts";
import { redactSecrets } from "../logger.ts";
import { recoverToolCalls } from "./text-tool-calls.ts";
import {
  codeForStatus,
  ProviderError,
  type ChatMessage,
  type ChatRequest,
  type ChatResult,
  type ProviderAdapter,
  type ProviderConfig,
  type ToolCall,
} from "./types.ts";

/**
 * Adapter für `/chat/completions` (OpenAI, OpenRouter, Ollama `/v1`, LM Studio, vLLM).
 * Bilder gehen als Data-URL (Base64), nie als interne URL: lokale Modelle könnten sie nicht laden.
 * Mit `onText` wird gestreamt (SSE, `stream: true`); Tool-Call-Fragmente werden pro Index zusammengesetzt.
 */
export class OpenAICompatibleAdapter implements ProviderAdapter {
  private readonly config: ProviderConfig;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(config: ProviderConfig, options: { timeoutMs?: number; fetchImpl?: typeof fetch } = {}) {
    this.config = config;
    this.timeoutMs = options.timeoutMs ?? 60_000;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async chat(request: ChatRequest): Promise<ChatResult> {
    const url = this.config.baseUrl.replace(/\/+$/, "") + "/chat/completions";
    const body = {
      model: request.model,
      max_tokens: request.maxTokens,
      messages: [{ role: "system", content: request.system }, ...request.messages.filter((m) => !isEmptyAssistant(m)).map(toWireMessage)],
      ...(request.tools.length
        ? {
            tools: request.tools.map((tool) => ({
              type: "function",
              function: { name: tool.name, description: tool.description, parameters: tool.parameters },
            })),
            tool_choice: "auto",
          }
        : {}),
      // include_usage: ohne liefern Streams (OpenAI, Ollama) keine Token-Zahlen.
      ...(request.onText ? { stream: true, stream_options: { include_usage: true } } : {}),
      // Denkmodus: Ollama/OpenAI verstehen reasoning_effort ("none" schaltet ab). Ohne Einstellung
      // nichts senden: Modelle ohne Denkmodus lehnen den Parameter teils ab.
      ...(this.config.thinking === "off" ? { reasoning_effort: "none" } : this.config.thinking === "on" ? { reasoning_effort: "medium" } : {}),
    };

    const headers: Record<string, string> = { "content-type": "application/json" };
    if (this.config.apiKey) headers.authorization = `Bearer ${this.config.apiKey}`;

    const signals = [AbortSignal.timeout(this.timeoutMs)];
    if (request.signal) signals.push(request.signal);

    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.any(signals),
      });
    } catch (error) {
      const name = (error as Error)?.name;
      if (name === "TimeoutError") throw new ProviderError("timeout", "Zeitüberschreitung beim Provider");
      if (name === "AbortError") throw new ProviderError("unknown", "Abgebrochen");
      throw new ProviderError("network", `Provider nicht erreichbar: ${this.safe(causeMessage(error))}`);
    }

    if (request.onText && response.ok && (response.headers.get("content-type") ?? "").includes("text/event-stream")) {
      return this.readStream(response, request.onText, request.tools.map((tool) => tool.name), request.onReasoning);
    }

    const raw = await response.text();
    if (!response.ok) {
      throw new ProviderError(codeForStatus(response.status), this.safe(errorMessage(raw, response.status)), response.status);
    }

    let data: OpenAIResponse;
    try {
      data = JSON.parse(raw) as OpenAIResponse;
    } catch {
      throw new ProviderError("bad_request", "Antwort des Providers ist kein JSON");
    }
    const choice = data.choices?.[0];
    if (!choice?.message) throw new ProviderError("unknown", "Antwort des Providers enthält keine Nachricht");

    const toolCalls: ToolCall[] = (choice.message.tool_calls ?? [])
      .filter((call) => call?.function?.name)
      .map((call, index) => ({
        id: call.id ?? `call_${index}`,
        name: call.function.name,
        arguments: parseArguments(call.function.arguments),
      }));

    // Reasoning (eigenes Feld bei Ollama/vLLM/OpenRouter) ist nie Antworttext; <think>-Tags im Text ebenso.
    const content = stripThinking(typeof choice.message.content === "string" ? choice.message.content : "");
    if (request.onReasoning && (content.hadThinking || choice.message.reasoning || choice.message.reasoning_content)) request.onReasoning();
    return finalize(
      content.text,
      toolCalls,
      choice.finish_reason ?? "",
      { inputTokens: data.usage?.prompt_tokens ?? 0, outputTokens: data.usage?.completion_tokens ?? 0 },
      request.tools.map((tool) => tool.name),
    );
  }

  /** Liest eine SSE-Antwort von /chat/completions. */
  private async readStream(
    response: Response,
    onText: (delta: string) => void,
    toolNames: string[],
    onReasoning?: () => void,
  ): Promise<ChatResult> {
    let text = "";
    const think = new ThinkStreamFilter();
    let finish = "";
    let usage = { inputTokens: 0, outputTokens: 0 };
    const calls = new Map<number, { id: string; name: string; args: string }>();
    const decoder = new TextDecoder();
    let buffer = "";

    const handle = (line: string) => {
      if (!line.startsWith("data:")) return;
      const data = line.slice(5).trim();
      if (!data || data === "[DONE]") return;
      let chunk: OpenAIStreamChunk;
      try {
        chunk = JSON.parse(data) as OpenAIStreamChunk;
      } catch {
        return;
      }
      if (chunk.usage) usage = { inputTokens: chunk.usage.prompt_tokens ?? 0, outputTokens: chunk.usage.completion_tokens ?? 0 };
      const choice = chunk.choices?.[0];
      if (!choice) return;
      if (choice.finish_reason) finish = choice.finish_reason;
      const delta = choice.delta ?? {};
      if (onReasoning && (delta.reasoning || delta.reasoning_content)) onReasoning();
      if (typeof delta.content === "string" && delta.content) {
        const part = think.push(delta.content);
        if (part.thinking) onReasoning?.();
        if (part.visible) {
          text += part.visible;
          onText(part.visible);
        }
      }
      for (const part of delta.tool_calls ?? []) {
        const index = part.index ?? 0;
        const current = calls.get(index) ?? { id: "", name: "", args: "" };
        if (part.id) current.id = part.id;
        if (part.function?.name) current.name += part.function.name;
        if (part.function?.arguments) current.args += part.function.arguments;
        calls.set(index, current);
      }
    };

    try {
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        buffer += decoder.decode(chunk, { stream: true });
        let newline = buffer.indexOf("\n");
        while (newline >= 0) {
          handle(buffer.slice(0, newline).replace(/\r$/, ""));
          buffer = buffer.slice(newline + 1);
          newline = buffer.indexOf("\n");
        }
      }
      if (buffer) handle(buffer);
      const rest = think.flush();
      if (rest) {
        text += rest;
        onText(rest);
      }
    } catch (error) {
      const name = (error as Error)?.name;
      if (name === "TimeoutError") throw new ProviderError("timeout", "Zeitüberschreitung beim Provider");
      if (name === "AbortError") throw new ProviderError("unknown", "Abgebrochen");
      throw new ProviderError("network", `Verbindung zum Provider abgebrochen: ${this.safe(causeMessage(error))}`);
    }

    const toolCalls: ToolCall[] = [...calls.entries()]
      .sort(([a], [b]) => a - b)
      .filter(([, call]) => call.name)
      .map(([index, call]) => ({ id: call.id || `call_${index}`, name: call.name, arguments: parseArguments(call.args) }));
    return finalize(stripThinking(text).text, toolCalls, finish, usage, toolNames);
  }

  private safe(text: string): string {
    return redactSecrets(text, this.config.apiKey ? [this.config.apiKey] : []).slice(0, 300);
  }
}

interface OpenAIResponse {
  choices?: Array<{
    finish_reason?: string;
    message?: {
      content?: string | null;
      reasoning?: string | null;
      reasoning_content?: string | null;
      tool_calls?: Array<{ id?: string; function: { name: string; arguments?: string } }>;
    };
  }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

interface OpenAIStreamChunk {
  choices?: Array<{
    finish_reason?: string | null;
    delta?: {
      content?: string | null;
      reasoning?: string | null;
      reasoning_content?: string | null;
      tool_calls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }>;
    };
  }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

/** Antwort ohne Text und ohne Tool-Calls (z. B. nur Denken): nicht zurückschicken. */
function isEmptyAssistant(message: ChatMessage): boolean {
  return message.role === "assistant" && !message.text && !message.toolCalls.length;
}

function toWireMessage(message: ChatMessage): Record<string, unknown> {
  switch (message.role) {
    case "user":
      return {
        role: "user",
        content: message.content.map((part) =>
          part.type === "text"
            ? { type: "text", text: part.text }
            : { type: "image_url", image_url: { url: `data:${part.mediaType};base64,${part.base64}` } },
        ),
      };
    case "assistant":
      return {
        role: "assistant",
        // Leerer String statt null: Ollama lehnt null ab ("invalid message content type: <nil>").
        content: message.text || "",
        ...(message.toolCalls.length
          ? {
              tool_calls: message.toolCalls.map((call) => ({
                id: call.id,
                type: "function",
                function: { name: call.name, arguments: JSON.stringify(call.arguments) },
              })),
            }
          : {}),
      };
    case "tool":
      return { role: "tool", tool_call_id: message.toolCallId, content: message.content };
  }
}

/** Stop-Grund ableiten; fehlen echte Tool-Calls, Text-Tool-Calls registrierter Tools übernehmen. */
function finalize(text: string, toolCalls: ToolCall[], finish: string, usage: ChatResult["usage"], toolNames: string[]): ChatResult {
  if (!toolCalls.length && finish !== "length") {
    const recovered = recoverToolCalls(text, toolNames);
    if (recovered) return { text: recovered.text, toolCalls: recovered.toolCalls, stopReason: "tool_use", usage };
  }
  return {
    text,
    toolCalls,
    stopReason: toolCalls.length ? "tool_use" : finish === "length" ? "max_tokens" : finish === "content_filter" ? "refusal" : finish === "stop" ? "end" : "other",
    usage,
  };
}

function parseArguments(raw: string | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : { _raw: raw };
  } catch {
    return { _raw: raw };
  }
}

function errorMessage(raw: string, status: number): string {
  try {
    const data = JSON.parse(raw) as { error?: { message?: string } | string; message?: string };
    const message = typeof data.error === "string" ? data.error : (data.error?.message ?? data.message);
    if (message) return `HTTP ${status}: ${message}`;
  } catch {
    // kein JSON
  }
  return `HTTP ${status}`;
}

function causeMessage(error: unknown): string {
  const cause = (error as { cause?: { code?: string; message?: string } })?.cause;
  return cause?.code ?? cause?.message ?? (error as Error)?.message ?? "unbekannter Fehler";
}
