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
import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { canonicalString, sign } from "../src/hmac.ts";
import { createLogger } from "../src/logger.ts";
import { createAgentServer } from "../src/server.ts";
import type { ProviderAdapter } from "../src/providers/index.ts";

const SECRET = randomBytes(32).toString("hex");
const KEY = "sk-live-should-never-be-logged";
const logLines: string[] = [];
let base = "";
let close: () => void;

const fakeProvider: ProviderAdapter = {
  async chat(request) {
    const name = request.tools[0].name;
    return {
      text: "",
      toolCalls: [{ id: "1", name, arguments: name === "report_color" ? { color: "red" } : { status: "ok" } }],
      stopReason: "tool_use",
      usage: { inputTokens: 1, outputTokens: 1 },
    };
  },
};

before(async () => {
  const server = createAgentServer({
    secret: SECRET,
    logger: createLogger("debug", (line) => logLines.push(line)),
    providerFactory: () => fakeProvider,
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => server.close();
});
after(() => close());

function signedHeaders(body: string, path = "/v1/provider/test") {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = randomBytes(12).toString("hex");
  return {
    "content-type": "application/json",
    "x-npvc-timestamp": timestamp,
    "x-npvc-nonce": nonce,
    "x-npvc-signature": sign(SECRET, canonicalString(timestamp, nonce, "POST", path, body)),
  };
}

test("GET /health ohne Signatur", async () => {
  const res = await fetch(`${base}/health`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { status: "ok" });
});

test("POST /v1/provider/test: ohne gültige Signatur 401", async () => {
  const body = JSON.stringify({ provider: { type: "openai-compatible", baseUrl: "http://x/v1", model: "m" } });
  const res = await fetch(`${base}/v1/provider/test`, { method: "POST", body, headers: { "content-type": "application/json" } });
  assert.equal(res.status, 401);
  const tampered = await fetch(`${base}/v1/provider/test`, { method: "POST", body: body + " ", headers: signedHeaders(body) });
  assert.equal(tampered.status, 401);
});

test("POST /v1/provider/test: signiert, Ergebnis ok, Key nicht im Log", async () => {
  const body = JSON.stringify({ provider: { type: "anthropic", model: "claude-opus-5-5", apiKey: KEY } });
  const res = await fetch(`${base}/v1/provider/test`, { method: "POST", body, headers: signedHeaders(body) });
  assert.equal(res.status, 200);
  const result = await res.json();
  assert.equal(result.ok, true);
  assert.equal(result.toolCalling.code, "ok");
  assert.equal(result.vision.code, "ok");
  assert.ok(!JSON.stringify(result).includes(KEY));
  assert.ok(logLines.length > 0);
  assert.ok(!logLines.join("\n").includes(KEY), "API-Key darf nie geloggt werden");
});

test("POST /v1/provider/test: ungültige Konfiguration 400", async () => {
  const body = JSON.stringify({ provider: { type: "unbekannt", model: "m" } });
  const res = await fetch(`${base}/v1/provider/test`, { method: "POST", body, headers: signedHeaders(body) });
  assert.equal(res.status, 400);
});

test("Unbekannte Route 404, zu großer Body 413", async () => {
  assert.equal((await fetch(`${base}/v1/unknown`)).status, 404);
  assert.equal((await fetch(`${base}/v1/runs`, { method: "POST", body: "{}" })).status, 401);
  const big = "x".repeat(70 * 1024);
  const res = await fetch(`${base}/v1/provider/test`, { method: "POST", body: big, headers: signedHeaders(big) });
  assert.equal(res.status, 413);
});
