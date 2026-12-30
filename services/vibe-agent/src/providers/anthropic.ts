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

import Anthropic from "@anthropic-ai/sdk";
import { redactSecrets } from "../logger.ts";
import {
  ProviderError,
  type ChatMessage,
  type ChatRequest,
  type ChatResult,
  type ProviderAdapter,
  type ProviderConfig,
} from "./types.ts";

/**
 * Adapter für die native Anthropic Messages API über das offizielle SDK.
 *
 * Hinweis: Aktuelle Claude-Modelle lehnen erzwungenes `tool_choice` (`any`/`tool`) mit HTTP 400
 * ab. Der Adapter sendet deshalb immer `auto`; ob ein Tool aufgerufen werden soll, steuert der
 * Prompt. Den Key setzt immer WP (nie aus der Umgebung lesen: der Agent hat keine eigenen Keys).
 */
export class AnthropicAdapter implements ProviderAdapter {
  private readonly config: ProviderConfig;
  private readonly client: Anthropic;

  constructor(config: ProviderConfig, options: { timeoutMs?: number; maxRetries?: number } = {}) {
    if (!config.apiKey) throw new ProviderError("auth", "Für Anthropic ist ein API-Key erforderlich");
    this.config = config;
    this.client = new Anthropic({
      apiKey: config.apiKey,
      baseURL: config.baseUrl ? config.baseUrl.replace(/\/+$/, "") : undefined,
      timeout: options.timeoutMs ?? 60_000,
      maxRetries: options.maxRetries ?? 1,
    });
  }

  async chat(request: ChatRequest): Promise<ChatResult> {
    let response: Anthropic.Message;
    try {
      const params = {
          model: request.model,
          max_tokens: request.maxTokens,
          system: request.system,
          messages: toWireMessages(request.messages),
          ...(request.tools.length
            ? {
                tools: request.tools.map((tool) => ({
                  name: tool.name,
                  description: tool.description,
                  input_schema: tool.parameters as Anthropic.Tool.InputSchema,
                })),
                tool_choice: { type: "auto" as const },
              }
            : {}),
        };
      if (request.onText) {
        // Streaming (auch gegen Request-Timeouts bei langen Antworten); Ergebnis wie bei create().
        const stream = this.client.messages.stream(params, { signal: request.signal });
        const onText = request.onText;
        stream.on("text", (delta) => onText(delta));
        response = await stream.finalMessage();
      } else {
        response = await this.client.messages.create(params, { signal: request.signal });
      }
    } catch (error) {
      throw this.mapError(error);
    }

    let text = "";
    const toolCalls: ChatResult["toolCalls"] = [];
    for (const block of response.content) {
      if (block.type === "text") text += block.text;
      if (block.type === "tool_use") {
        const input = block.input;
        toolCalls.push({
          id: block.id,
          name: block.name,
          arguments: input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : {},
        });
      }
    }

    const stop = response.stop_reason;
    return {
      text,
      toolCalls,
      stopReason:
        stop === "tool_use"
          ? "tool_use"
          : stop === "end_turn" || stop === "stop_sequence"
            ? "end"
            : stop === "max_tokens"
              ? "max_tokens"
              : stop === "refusal"
                ? "refusal"
                : "other",
      usage: { inputTokens: response.usage.input_tokens, outputTokens: response.usage.output_tokens },
      // Thinking-Blöcke müssen im selben Run unverändert zurück (sonst 400 bei Tool-Runden).
      raw: response.content,
    };
  }

  private mapError(error: unknown): ProviderError {
    const safe = (text: string) => redactSecrets(text, this.config.apiKey ? [this.config.apiKey] : []).slice(0, 300);
    // Spezifisch vor allgemein: Timeout erbt von ConnectionError, alle Statusfehler von APIError.
    if (error instanceof Anthropic.APIConnectionTimeoutError) return new ProviderError("timeout", "Zeitüberschreitung beim Provider");
    if (error instanceof Anthropic.APIUserAbortError) return new ProviderError("unknown", "Abgebrochen");
    if (error instanceof Anthropic.APIConnectionError) return new ProviderError("network", `Provider nicht erreichbar: ${safe(error.message)}`);
    if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
      return new ProviderError("auth", safe(apiMessage(error)), error.status);
    }
    if (error instanceof Anthropic.NotFoundError) return new ProviderError("not_found", safe(apiMessage(error)), error.status);
    if (error instanceof Anthropic.RateLimitError) return new ProviderError("rate_limit", safe(apiMessage(error)), error.status);
    if (error instanceof Anthropic.BadRequestError) return new ProviderError("bad_request", safe(apiMessage(error)), error.status);
    if (error instanceof Anthropic.InternalServerError) return new ProviderError("server", safe(apiMessage(error)), error.status);
    if (error instanceof Anthropic.APIError) {
      return new ProviderError(error.status && error.status >= 500 ? "server" : "unknown", safe(apiMessage(error)), error.status);
    }
    return new ProviderError("unknown", safe((error as Error)?.message ?? String(error)));
  }
}

/** Das SDK packt den ganzen Fehler-Body als JSON in message; die eigentliche Meldung steht in error.error. */
function apiMessage(error: InstanceType<typeof Anthropic.APIError>): string {
  const body = error.error as { error?: { type?: string; message?: string }; message?: string } | undefined;
  const inner = body?.error;
  const text = inner?.message ? (inner.type ? `${inner.message} (${inner.type})` : inner.message) : typeof body?.message === "string" ? body.message : "";
  return text ? `HTTP ${error.status}: ${text}` : error.message;
}

function toWireMessages(messages: ChatMessage[]): Anthropic.MessageParam[] {
  const out: Anthropic.MessageParam[] = [];
  for (const message of messages) {
    if (message.role === "user") {
      out.push({
        role: "user",
        content: message.content.map((part) =>
          part.type === "text"
            ? { type: "text" as const, text: part.text }
            : {
                type: "image" as const,
                source: {
                  type: "base64" as const,
                  media_type: part.mediaType as Anthropic.Base64ImageSource["media_type"],
                  data: part.base64,
                },
              },
        ),
      });
    } else if (message.role === "assistant") {
      if (Array.isArray(message.raw)) {
        out.push({ role: "assistant", content: message.raw as Anthropic.ContentBlockParam[] });
        continue;
      }
      // Aus dem gespeicherten Verlauf (ohne Thinking-Blöcke: alle zu entfernen ist erlaubt).
      const content: Anthropic.ContentBlockParam[] = [];
      if (message.text) content.push({ type: "text", text: message.text });
      if (!content.length && !message.toolCalls.length) content.push({ type: "text", text: "…" });
      for (const call of message.toolCalls) {
        content.push({ type: "tool_use", id: call.id, name: call.name, input: call.arguments });
      }
      out.push({ role: "assistant", content });
    } else {
      // Alle Tool-Ergebnisse einer Runde gehören in EINE User-Nachricht.
      const block: Anthropic.ToolResultBlockParam = {
        type: "tool_result",
        tool_use_id: message.toolCallId,
        content: message.content,
        ...(message.isError ? { is_error: true } : {}),
      };
      const last = out[out.length - 1];
      if (last?.role === "user" && Array.isArray(last.content) && last.content.every((b) => b.type === "tool_result")) {
        last.content.push(block);
      } else {
        out.push({ role: "user", content: [block] });
      }
    }
  }
  return out;
}
