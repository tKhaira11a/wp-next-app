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
 * HMAC-signierte Aufrufe Builder → WordPress (interne REST-Routen nextpress-vibe/v1/internal/builder/*).
 * Signiert wird die REST-Route (z. B. "/nextpress-vibe/v1/internal/builder/claim"), damit
 * das Präfix (/wp-json) keine Rolle spielt. Gegenstück: NPVC_Builder_Rest::verify() in PHP.
 */

import { randomBytes } from "node:crypto";
import { canonicalString, sign } from "./hmac.ts";

export class WpError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export class WpClient {
  private readonly baseUrl: string;
  private readonly secret: string;
  private readonly timeoutMs: number;
  constructor(baseUrl: string, secret: string, timeoutMs = 60_000) {
    this.baseUrl = baseUrl;
    this.secret = secret;
    this.timeoutMs = timeoutMs;
  }

  async call<T = unknown>(method: "GET" | "POST", route: string, payload?: unknown): Promise<T> {
    const body = payload === undefined ? "" : JSON.stringify(payload);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const nonce = randomBytes(16).toString("hex");
    const signature = sign(this.secret, canonicalString(timestamp, nonce, method, route, body));
    const response = await fetch(`${this.baseUrl}/wp-json${route}`, {
      method,
      headers: {
        "content-type": "application/json",
        "x-npvc-timestamp": timestamp,
        "x-npvc-nonce": nonce,
        "x-npvc-signature": signature,
      },
      body: body || undefined,
      redirect: "error",
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const textBody = await response.text();
    let data: unknown = null;
    try {
      data = textBody ? JSON.parse(textBody) : null;
    } catch {
      data = null;
    }
    if (!response.ok) {
      const message = data && typeof data === "object" && "message" in data ? String((data as { message: unknown }).message) : `HTTP ${response.status}`;
      throw new WpError(message, response.status);
    }
    return data as T;
  }
}
