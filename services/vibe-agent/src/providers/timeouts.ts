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
import type { ProviderConfig } from "./types.ts";

/**
 * Timeouts für LLM-Anfragen (env-getrieben, Sekunden):
 *  - VIBE_AGENT_LLM_TIMEOUT        Cloud-Provider, Default 300
 *  - VIBE_AGENT_LOCAL_LLM_TIMEOUT  lokale Provider (Ollama, LM Studio …), Default 900: der erste
 *                                  Request lädt das Modell in den Speicher (Kaltstart, oft Minuten)
 *  - VIBE_AGENT_TEST_TIMEOUT       höchstens so lange wartet „Verbindung testen“ pro Anfrage, Default 240
 */
export interface Timeouts {
  remoteMs: number;
  localMs: number;
  testMs: number;
}

export function timeoutsFromEnv(env: NodeJS.ProcessEnv = process.env): Timeouts {
  const seconds = (value: string | undefined, fallback: number) => {
    const n = Number(value);
    return (Number.isFinite(n) && n >= 5 && n <= 3600 ? n : fallback) * 1000;
  };
  return {
    remoteMs: seconds(env.VIBE_AGENT_LLM_TIMEOUT, 300),
    localMs: seconds(env.VIBE_AGENT_LOCAL_LLM_TIMEOUT, 900),
    testMs: seconds(env.VIBE_AGENT_TEST_TIMEOUT, 240),
  };
}

/** Lokal = Host-Rechner, privates Netz oder Docker-Dienstname (kein öffentlicher Hostname). */
export function isLocalBaseUrl(baseUrl: string): boolean {
  let host: string;
  try {
    host = new URL(baseUrl).hostname.toLowerCase().replace(/^\[|\]$/g, "");
  } catch {
    return false;
  }
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return true;
  if (host === "::1" || /^f[cd][0-9a-f]{2}:/.test(host) || /^fe80:/.test(host)) return true;
  const ipv4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
  }
  return !host.includes(".");
}

export function timeoutFor(config: ProviderConfig, timeouts: Timeouts): number {
  return config.type === "openai-compatible" && isLocalBaseUrl(config.baseUrl) ? timeouts.localMs : timeouts.remoteMs;
}
