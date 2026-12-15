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

import { createHash, createHmac, timingSafeEqual } from "node:crypto";

/**
 * HMAC-Signatur zwischen WordPress und vibe-builder (gleiches Schema wie beim vibe-agent).
 *
 * Kanonischer String (Zeilen mit "\n" verbunden):
 *   timestamp, nonce, METHOD, path (inkl. Query), sha256-hex(body)
 * Header: X-Npvc-Timestamp (Unix-Sekunden), X-Npvc-Nonce (16–64 Zeichen [A-Za-z0-9_-]),
 *         X-Npvc-Signature (hex HMAC-SHA256).
 * Gegenstück in PHP: NPVC_Builder_Client (nextpress_vibe_coder).
 */

export const HEADER_TIMESTAMP = "x-npvc-timestamp";
export const HEADER_NONCE = "x-npvc-nonce";
export const HEADER_SIGNATURE = "x-npvc-signature";

const MAX_SKEW_SECONDS = 300;
const NONCE_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;

export function canonicalString(
  timestamp: string,
  nonce: string,
  method: string,
  path: string,
  body: string | Buffer,
): string {
  const bodyHash = createHash("sha256").update(body).digest("hex");
  return [timestamp, nonce, method.toUpperCase(), path, bodyHash].join("\n");
}

export function sign(secret: string, canonical: string): string {
  return createHmac("sha256", secret).update(canonical).digest("hex");
}

export type VerifyResult = { ok: true } | { ok: false; reason: string };

/**
 * Prüft Signatur, Zeitfenster und Nonce-Wiederverwendung. Die Nonce-Liste lebt im Speicher
 * und hält jede Nonce so lange, wie ihr Zeitstempel gültig wäre.
 */
export class HmacVerifier {
  private readonly secret: string;
  private readonly now: () => number;
  private readonly seen = new Map<string, number>();

  constructor(secret: string, now: () => number = () => Math.floor(Date.now() / 1000)) {
    if (!secret || secret.length < 32) {
      throw new Error("HMAC-Secret fehlt oder ist kürzer als 32 Zeichen");
    }
    this.secret = secret;
    this.now = now;
  }

  verify(
    headers: Record<string, string | string[] | undefined>,
    method: string,
    path: string,
    body: string | Buffer,
  ): VerifyResult {
    const timestamp = single(headers[HEADER_TIMESTAMP]);
    const nonce = single(headers[HEADER_NONCE]);
    const signature = single(headers[HEADER_SIGNATURE]);
    if (!timestamp || !nonce || !signature) return { ok: false, reason: "missing_headers" };
    if (!/^\d{1,12}$/.test(timestamp)) return { ok: false, reason: "bad_timestamp" };
    if (!NONCE_PATTERN.test(nonce)) return { ok: false, reason: "bad_nonce" };

    const now = this.now();
    if (Math.abs(now - Number(timestamp)) > MAX_SKEW_SECONDS) return { ok: false, reason: "expired" };

    const expected = Buffer.from(sign(this.secret, canonicalString(timestamp, nonce, method, path, body)), "hex");
    const given = /^[0-9a-f]{64}$/i.test(signature) ? Buffer.from(signature, "hex") : Buffer.alloc(0);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      return { ok: false, reason: "bad_signature" };
    }

    this.prune(now);
    if (this.seen.has(nonce)) return { ok: false, reason: "replay" };
    this.seen.set(nonce, Number(timestamp) + MAX_SKEW_SECONDS);
    return { ok: true };
  }

  private prune(now: number): void {
    for (const [nonce, expires] of this.seen) {
      if (expires < now) this.seen.delete(nonce);
    }
  }
}

function single(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}
