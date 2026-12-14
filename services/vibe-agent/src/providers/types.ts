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

/**
 * Provider-neutrale Typen. Die Adapter übersetzen von hier in das jeweilige Wire-Format
 * (OpenAI Chat Completions bzw. Anthropic Messages) und zurück. Der Agent-Loop (M3) kennt
 * nur diese Typen.
 */

export const PROVIDER_TYPES = ["openai-compatible", "anthropic"] as const;
export type ProviderType = (typeof PROVIDER_TYPES)[number];

export interface ProviderConfig {
  type: ProviderType;
  /** Basis-URL inkl. Versionspfad bei OpenAI-kompatiblen Endpunkten, z. B. https://api.openai.com/v1 */
  baseUrl: string;
  model: string;
  /** Optional: lokale Endpunkte (Ollama, LM Studio) brauchen oft keinen Key. */
  apiKey?: string;
  /** Optionales separates Modell für Bild-Input. Fehlt es, wird `model` verwendet. */
  visionModel?: string;
  /** Denkmodus (nur OpenAI-kompatibel): fehlt = Standard des Modells. */
  thinking?: "on" | "off";
}

export type ContentPart =
  | { type: "text"; text: string }
  | { type: "image"; mediaType: string; base64: string };

export interface ToolCall {
  id: string;
  name: string;
  /** Bereits geparstes JSON-Objekt. Ungültiges JSON landet als `{ _raw: "…" }`. */
  arguments: Record<string, unknown>;
}

export type ChatMessage =
  | { role: "user"; content: ContentPart[] }
  | {
      role: "assistant";
      text: string;
      toolCalls: ToolCall[];
      /**
       * Provider-eigene Rohform der Antwort (z. B. Anthropic-Content-Blöcke inkl. Thinking).
       * Wird innerhalb eines Runs unverändert zurückgeschickt und nie gespeichert.
       */
      raw?: unknown;
    }
  | { role: "tool"; toolCallId: string; content: string; isError?: boolean };

export interface ToolDefinition {
  name: string;
  description: string;
  /** JSON-Schema (type: object) */
  parameters: Record<string, unknown>;
}

export interface ChatRequest {
  model: string;
  system: string;
  messages: ChatMessage[];
  tools: ToolDefinition[];
  maxTokens: number;
  signal?: AbortSignal;
  /** Streaming: wird mit jedem Textstück aufgerufen. Ohne Callback: eine Antwort am Stück. */
  onText?: (delta: string) => void;
  /** Wird aufgerufen, solange das Modell denkt (Reasoning-Ausgabe, nie als Text weitergegeben). */
  onReasoning?: () => void;
}

export interface ChatResult {
  text: string;
  toolCalls: ToolCall[];
  /** normalisiert: end | tool_use | max_tokens | refusal | other */
  stopReason: "end" | "tool_use" | "max_tokens" | "refusal" | "other";
  usage: { inputTokens: number; outputTokens: number };
  /** Rohform für den nächsten Request desselben Runs (siehe ChatMessage.raw). */
  raw?: unknown;
}

export interface ProviderAdapter {
  chat(request: ChatRequest): Promise<ChatResult>;
}

export type ProviderErrorCode =
  | "auth"
  | "not_found"
  | "rate_limit"
  | "bad_request"
  | "timeout"
  | "network"
  | "server"
  | "unknown";

/**
 * Fehler mit stabilem Code für die UI. `message` darf nie den API-Key enthalten;
 * Provider-Fehlertexte werden deshalb gekürzt und durch `redactSecrets` geschickt.
 */
export class ProviderError extends Error {
  readonly code: ProviderErrorCode;
  readonly status: number | undefined;

  constructor(code: ProviderErrorCode, message: string, status?: number) {
    super(message);
    this.name = "ProviderError";
    this.code = code;
    this.status = status;
  }
}

export function codeForStatus(status: number): ProviderErrorCode {
  if (status === 401 || status === 403) return "auth";
  if (status === 404) return "not_found";
  if (status === 429) return "rate_limit";
  if (status === 408 || status === 504) return "timeout";
  if (status >= 500) return "server";
  if (status >= 400) return "bad_request";
  return "unknown";
}
