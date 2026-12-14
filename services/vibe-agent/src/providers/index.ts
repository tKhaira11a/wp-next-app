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

import { AnthropicAdapter } from "./anthropic.ts";
import { OpenAICompatibleAdapter } from "./openai-compatible.ts";
import { PROVIDER_TYPES, ProviderError, type ProviderAdapter, type ProviderConfig } from "./types.ts";

export * from "./types.ts";
export * from "./timeouts.ts";

/**
 * Prüft die Konfiguration aus WP (untrusted bis hierher: kommt zwar HMAC-signiert, aber
 * aus einem Formular) und erzeugt den passenden Adapter.
 */
export function parseProviderConfig(input: unknown): ProviderConfig {
  const data = (input ?? {}) as Record<string, unknown>;
  const type = data.type;
  if (typeof type !== "string" || !(PROVIDER_TYPES as readonly string[]).includes(type)) {
    throw new ProviderError("bad_request", "Unbekannter Provider-Typ");
  }
  const model = typeof data.model === "string" ? data.model.trim() : "";
  if (!model || model.length > 200) throw new ProviderError("bad_request", "Modell fehlt");

  let baseUrl = typeof data.baseUrl === "string" ? data.baseUrl.trim() : "";
  if (!baseUrl && type === "anthropic") baseUrl = "https://api.anthropic.com";
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new ProviderError("bad_request", "Basis-URL ist ungültig");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new ProviderError("bad_request", "Basis-URL muss http(s) sein");
  }
  if (parsed.username || parsed.password) {
    throw new ProviderError("bad_request", "Zugangsdaten gehören nicht in die Basis-URL");
  }

  const apiKey = typeof data.apiKey === "string" && data.apiKey ? data.apiKey : undefined;
  const visionModel = typeof data.visionModel === "string" && data.visionModel.trim() ? data.visionModel.trim() : undefined;
  const thinking = data.thinking === "on" || data.thinking === "off" ? data.thinking : undefined;
  return { type: type as ProviderConfig["type"], baseUrl, model, apiKey, visionModel, ...(thinking ? { thinking } : {}) };
}

export function createProvider(config: ProviderConfig, options: { timeoutMs?: number } = {}): ProviderAdapter {
  return config.type === "anthropic"
    ? new AnthropicAdapter(config, options)
    : new OpenAICompatibleAdapter(config, options);
}
