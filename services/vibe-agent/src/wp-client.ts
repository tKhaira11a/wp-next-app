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
import { encodeInput, type AbilityInfo } from "./tools.ts";

export interface AbilityResult {
  ok: boolean;
  status: number;
  /** JSON-Text der Antwort (Ergebnis oder WP-Fehler {code,message}). */
  body: string;
}

/** Für WP gespeicherte Nachricht (Parts wie in NPVC_Runs). */
export interface StoredMessage {
  role: "assistant" | "tool";
  parts: Array<Record<string, unknown>>;
}

/**
 * Aufrufe an WordPress im Namen des Users: immer mit dem Run-Token (Authorization: NextpressRun …).
 * Die Basis-URL kommt im HMAC-signierten Run-Start von WP (interner Host).
 */
export class WpClient {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly fetchImpl: typeof fetch;

  constructor(baseUrl: string, token: string, fetchImpl: typeof fetch = fetch) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.token = token;
    this.fetchImpl = fetchImpl;
  }

  private async request(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<AbilityResult> {
    const signals = [AbortSignal.timeout(60_000)];
    if (signal) signals.push(signal);
    const response = await this.fetchImpl(`${this.baseUrl}/wp-json${path}`, {
      method,
      headers: {
        authorization: `NextpressRun ${this.token}`,
        accept: "application/json",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "manual",
      signal: AbortSignal.any(signals),
    });
    const text = await response.text();
    return { ok: response.ok, status: response.status, body: text };
  }

  async listAbilities(signal?: AbortSignal): Promise<AbilityInfo[]> {
    const result = await this.request("GET", "/wp-abilities/v1/abilities?category=nextpress-vibe&per_page=100", undefined, signal);
    if (!result.ok) throw new Error(`Abilities nicht ladbar (HTTP ${result.status})`);
    const data = JSON.parse(result.body) as unknown;
    return Array.isArray(data) ? (data as AbilityInfo[]) : [];
  }

  async runAbility(ability: AbilityInfo, input: Record<string, unknown>, signal?: AbortSignal): Promise<AbilityResult> {
    const path = `/wp-abilities/v1/abilities/${ability.name}/run`;
    if (ability.meta?.annotations?.readonly) {
      const query = encodeInput(input);
      return this.request("GET", query ? `${path}?${query}` : path, undefined, signal);
    }
    return this.request("POST", path, { input }, signal);
  }

  async saveMessages(runId: number, messages: StoredMessage[]): Promise<void> {
    if (!messages.length) return;
    const result = await this.request("POST", `/nextpress-vibe/v1/internal/runs/${runId}/messages`, { messages });
    if (!result.ok) throw new Error(`Nachrichten nicht gespeichert (HTTP ${result.status})`);
  }

  async finish(runId: number, data: Record<string, unknown>): Promise<{ changeset: unknown }> {
    const result = await this.request("POST", `/nextpress-vibe/v1/internal/runs/${runId}/finish`, data);
    if (!result.ok) throw new Error(`Run-Ende nicht gemeldet (HTTP ${result.status})`);
    const parsed = JSON.parse(result.body) as { changeset?: unknown };
    return { changeset: parsed.changeset ?? null };
  }
}
