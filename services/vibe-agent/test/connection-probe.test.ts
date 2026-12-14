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
import { runConnectionTest } from "../src/connection-test.ts";
import { createProvider, isLocalBaseUrl, parseProviderConfig, timeoutFor, timeoutsFromEnv } from "../src/providers/index.ts";
import { openaiCompletion, startMock, type RecordedRequest } from "./helpers.ts";

const MODEL = "qwen2.5-coder:14b-instruct-q4_K_M";
const toolCall = (req: RecordedRequest) => {
  const call = JSON.stringify(req.body).includes("image_url")
    ? { name: "report_color", arguments: '{"color":"red"}' }
    : { name: "report_status", arguments: '{"status":"ok"}' };
  return { status: 200, body: openaiCompletion({ content: null, tool_calls: [{ id: "c", type: "function", function: call }] }, "tool_calls") };
};

/** Ollama-ähnlicher Server: /v1/models, /api/ps, Chat mit optionaler Verzögerung (Kaltstart). */
function ollama(options: { loaded: boolean; delayMs?: number; models?: string[] }) {
  return async (req: RecordedRequest) => {
    if (req.url === "/v1/models") return { status: 200, body: { object: "list", data: (options.models ?? [MODEL]).map((id) => ({ id })) } };
    if (req.url === "/api/ps") return { status: 200, body: { models: options.loaded ? [{ name: MODEL }] : [] } };
    if (options.delayMs) await new Promise((r) => setTimeout(r, options.delayMs));
    return toolCall(req);
  };
}

test("Timeouts: lokale Provider großzügiger, env-gesteuert", () => {
  for (const url of ["http://host.docker.internal:11434/v1", "http://localhost:1234/v1", "http://172.18.0.1:11434/v1", "http://192.168.1.5/v1", "http://ollama:11434/v1", "http://[::1]:11434/v1"]) {
    assert.ok(isLocalBaseUrl(url), url);
  }
  for (const url of ["https://api.openai.com/v1", "https://openrouter.ai/api/v1", "http://8.8.8.8/v1"]) assert.ok(!isLocalBaseUrl(url), url);
  const t = timeoutsFromEnv({ VIBE_AGENT_LOCAL_LLM_TIMEOUT: "1200", VIBE_AGENT_LLM_TIMEOUT: "abc" });
  assert.deepEqual(t, { remoteMs: 300_000, localMs: 1_200_000, testMs: 240_000 });
  assert.equal(timeoutFor(parseProviderConfig({ type: "openai-compatible", baseUrl: "http://host.docker.internal:11434/v1", model: "m" }), t), 1_200_000);
  assert.equal(timeoutFor(parseProviderConfig({ type: "anthropic", model: "claude-opus-5-5", apiKey: "k" }), t), 300_000);
});

test("Verbindungstest: Kaltstart erkannt (Modell nicht geladen, Antwort kommt verzögert)", async () => {
  const mock = await startMock(ollama({ loaded: false, delayMs: 50 }));
  try {
    const config = parseProviderConfig({ type: "openai-compatible", baseUrl: `${mock.url}/v1`, model: MODEL });
    const result = await runConnectionTest(config, createProvider(config, { timeoutMs: 5000 }));
    assert.equal(result.ok, true);
    assert.equal(result.coldStart, true);
    assert.deepEqual(result.server, { reachable: true, modelListed: true, modelLoaded: false });
  } finally {
    await mock.close();
  }
});

test("Verbindungstest: Timeout bei erreichbarem Server = cold_start, kein harter Fehler", async () => {
  const mock = await startMock(ollama({ loaded: false, delayMs: 400 }));
  try {
    const config = parseProviderConfig({ type: "openai-compatible", baseUrl: `${mock.url}/v1`, model: MODEL });
    const result = await runConnectionTest(config, createProvider(config, { timeoutMs: 100 }), { requestTimeoutMs: 100 });
    assert.equal(result.ok, false);
    assert.equal(result.toolCalling.code, "cold_start");
    assert.equal(result.toolCalling.errorCode, "timeout");
    assert.equal(result.vision, null);
  } finally {
    await mock.close();
  }
});

test("Verbindungstest: echte Fehler sofort (Server weg, Modell unbekannt)", async () => {
  const started = Date.now();
  const down = parseProviderConfig({ type: "openai-compatible", baseUrl: "http://127.0.0.1:1/v1", model: MODEL });
  const unreachable = await runConnectionTest(down, createProvider(down, { timeoutMs: 600_000 }));
  assert.equal(unreachable.toolCalling.code, "provider_error");
  assert.equal(unreachable.toolCalling.errorCode, "network");
  assert.ok(Date.now() - started < 5000, "kein Warten auf den LLM-Timeout");

  const mock = await startMock(ollama({ loaded: true, models: ["llama3.1:8b", "qwen2.5:7b"] }));
  try {
    const config = parseProviderConfig({ type: "openai-compatible", baseUrl: `${mock.url}/v1`, model: MODEL });
    const result = await runConnectionTest(config, createProvider(config));
    assert.equal(result.toolCalling.errorCode, "not_found");
    assert.ok(result.toolCalling.detail?.includes("llama3.1:8b"));
    assert.equal(mock.requests.filter((r) => r.method === "POST").length, 0, "kein Chat-Request");
    // Ollama-Kurzname ohne Tag = :latest
    const short = parseProviderConfig({ type: "openai-compatible", baseUrl: `${mock.url}/v1`, model: "llama3.1:8b" });
    assert.equal((await runConnectionTest(short, createProvider(short))).server?.modelListed, true);
  } finally {
    await mock.close();
  }
});
