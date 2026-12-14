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

import assert from "node:assert/strict";
import { test } from "node:test";
import { canonicalString, HmacVerifier, sign } from "../src/hmac.ts";
import { createLogger, redact, redactSecrets } from "../src/logger.ts";

const SECRET = "s".repeat(40);
const NOW = 1_800_000_000;

function headersFor(body: string, overrides: Partial<Record<string, string>> = {}) {
  const timestamp = overrides.timestamp ?? String(NOW);
  const nonce = overrides.nonce ?? "nonce_abcdefghijklmnop";
  const signature = sign(SECRET, canonicalString(timestamp, nonce, "POST", "/v1/provider/test", body));
  return {
    "x-npvc-timestamp": timestamp,
    "x-npvc-nonce": nonce,
    "x-npvc-signature": overrides.signature ?? signature,
  };
}

test("HMAC: gültige Signatur wird akzeptiert, Wiederholung abgelehnt", () => {
  const verifier = new HmacVerifier(SECRET, () => NOW);
  const body = '{"a":1}';
  const headers = headersFor(body);
  assert.deepEqual(verifier.verify(headers, "POST", "/v1/provider/test", body), { ok: true });
  assert.deepEqual(verifier.verify(headers, "POST", "/v1/provider/test", body), { ok: false, reason: "replay" });
});

test("HMAC: manipulierter Body, falscher Pfad, abgelaufener Zeitstempel", () => {
  const verifier = new HmacVerifier(SECRET, () => NOW);
  const headers = headersFor('{"a":1}');
  assert.equal(verifier.verify(headers, "POST", "/v1/provider/test", '{"a":2}').ok, false);
  assert.equal(verifier.verify(headersFor("x", { nonce: "nonce_2abcdefghijklmn" }), "POST", "/other", "x").ok, false);
  const old = headersFor("x", { timestamp: String(NOW - 301), nonce: "nonce_3abcdefghijklmn" });
  assert.deepEqual(verifier.verify(old, "POST", "/v1/provider/test", "x"), { ok: false, reason: "expired" });
  assert.deepEqual(verifier.verify({}, "POST", "/v1/provider/test", "x"), { ok: false, reason: "missing_headers" });
});

test("HMAC: kurzes Secret wird beim Start abgelehnt", () => {
  assert.throws(() => new HmacVerifier("zu-kurz"));
});

test("Redaction: sensible Schlüssel und bekannte Secrets", () => {
  const out = redact(
    { apiKey: "sk-123456789", nested: { Authorization: "Bearer abc", note: "key sk-123456789 drin" }, list: [{ token: 1 }] },
    ["sk-123456789"],
  ) as any;
  assert.equal(out.apiKey, "[redacted]");
  assert.equal(out.nested.Authorization, "[redacted]");
  assert.equal(out.nested.note, "key [redacted] drin");
  assert.equal(out.list[0].token, "[redacted]");
  assert.equal(redactSecrets("Authorization: Bearer abcdefghijkl"), "Authorization: Bearer [redacted]");
});

test("Logger schreibt JSON ohne Secrets", () => {
  const lines: string[] = [];
  const logger = createLogger("info", (line) => lines.push(line));
  logger.debug("unsichtbar");
  logger.info("hallo", { apiKey: "geheim-123456", model: "m" });
  assert.equal(lines.length, 1);
  const entry = JSON.parse(lines[0]);
  assert.equal(entry.msg, "hallo");
  assert.equal(entry.apiKey, "[redacted]");
  assert.equal(entry.model, "m");
});

test("HMAC: gemeinsamer Testvektor mit PHP (nextpress_vibe_coder/tests/unit.test.php)", () => {
  const canonical = canonicalString("1800000000", "nonce_vector_0123456789", "post", "/v1/provider/test", '{"provider":{"type":"anthropic"}}');
  assert.equal(sign("vector-secret-0123456789abcdef0123456789", canonical), "5abf0a70ade2309b8174ccde1c083f60689368c5862b6607b3e97a8d3a3cded3");
});
