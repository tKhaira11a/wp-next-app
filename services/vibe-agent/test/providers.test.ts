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
import { RED_PNG_BASE64, runConnectionTest } from "../src/connection-test.ts";
import { createProvider, parseProviderConfig, ProviderError } from "../src/providers/index.ts";
import { anthropicMessage, openaiCompletion, startMock } from "./helpers.ts";

const KEY = "sk-test-0123456789abcdef";

test("OpenAI-kompatibel: Wire-Format, Bild als Data-URL, Tool-Call wird geparst", async () => {
  const mock = await startMock(() => ({
    status: 200,
    body: openaiCompletion(
      { content: null, tool_calls: [{ id: "call_1", type: "function", function: { name: "report_status", arguments: '{"status":"ok"}' } }] },
      "tool_calls",
    ),
  }));
  try {
    const provider = createProvider({ type: "openai-compatible", baseUrl: `${mock.url}/v1/`, model: "llama3.1", apiKey: KEY });
    const result = await provider.chat({
      model: "llama3.1",
      system: "sys",
      messages: [{ role: "user", content: [{ type: "text", text: "hi" }, { type: "image", mediaType: "image/png", base64: "AAAA" }] }],
      tools: [{ name: "report_status", description: "d", parameters: { type: "object", properties: {} } }],
      maxTokens: 100,
    });
    assert.equal(result.stopReason, "tool_use");
    assert.deepEqual(result.toolCalls, [{ id: "call_1", name: "report_status", arguments: { status: "ok" } }]);

    const sent = mock.requests[0];
    assert.equal(sent.url, "/v1/chat/completions");
    assert.equal(sent.headers.authorization, `Bearer ${KEY}`);
    assert.equal(sent.body.tool_choice, "auto");
    assert.equal(sent.body.messages[0].role, "system");
    assert.equal(sent.body.messages[1].content[1].image_url.url, "data:image/png;base64,AAAA");
    assert.equal(sent.body.tools[0].function.name, "report_status");
  } finally {
    await mock.close();
  }
});

test("OpenAI-kompatibel: ohne Key kein Authorization-Header (Ollama), Fehlertext ohne Key", async () => {
  const mock = await startMock(() => ({ status: 401, body: { error: { message: `invalid key ${KEY}` } } }));
  try {
    const noKey = createProvider({ type: "openai-compatible", baseUrl: mock.url, model: "m" });
    await assert.rejects(noKey.chat({ model: "m", system: "", messages: [], tools: [], maxTokens: 10 }));
    assert.equal(mock.requests[0].headers.authorization, undefined);

    const withKey = createProvider({ type: "openai-compatible", baseUrl: mock.url, model: "m", apiKey: KEY });
    await assert.rejects(withKey.chat({ model: "m", system: "", messages: [], tools: [], maxTokens: 10 }), (error: ProviderError) => {
      assert.equal(error.code, "auth");
      assert.ok(!error.message.includes(KEY), "Key darf nicht im Fehlertext stehen");
      return true;
    });
  } finally {
    await mock.close();
  }
});

test("OpenAI-kompatibel: nicht erreichbarer Host ergibt network-Fehler", async () => {
  const provider = createProvider({ type: "openai-compatible", baseUrl: "http://127.0.0.1:1/v1", model: "m" });
  await assert.rejects(provider.chat({ model: "m", system: "", messages: [], tools: [], maxTokens: 10 }), (error: ProviderError) => {
    assert.equal(error.code, "network");
    return true;
  });
});

test("Anthropic: SDK-Anfrage mit tool_choice auto, Bild als base64-Block, Tool-Ergebnisse gebündelt", async () => {
  const mock = await startMock(() => ({
    status: 200,
    body: anthropicMessage([{ type: "tool_use", id: "toolu_1", name: "report_status", input: { status: "ok" } }], "tool_use"),
  }));
  try {
    const provider = createProvider({ type: "anthropic", baseUrl: mock.url, model: "claude-opus-5-5", apiKey: KEY });
    const result = await provider.chat({
      model: "claude-opus-5-5",
      system: "sys",
      messages: [
        { role: "user", content: [{ type: "image", mediaType: "image/png", base64: "AAAA" }, { type: "text", text: "hi" }] },
        {
          role: "assistant",
          text: "",
          toolCalls: [
            { id: "a", name: "t", arguments: {} },
            { id: "b", name: "t", arguments: {} },
          ],
        },
        { role: "tool", toolCallId: "a", content: "1" },
        { role: "tool", toolCallId: "b", content: "2", isError: true },
      ],
      tools: [{ name: "report_status", description: "d", parameters: { type: "object", properties: {} } }],
      maxTokens: 100,
    });
    assert.equal(result.stopReason, "tool_use");
    assert.deepEqual(result.toolCalls, [{ id: "toolu_1", name: "report_status", arguments: { status: "ok" } }]);

    const sent = mock.requests[0];
    assert.equal(sent.url, "/v1/messages");
    // SDK ≥ 1.x sendet den Key als Bearer-Token, ältere Versionen als x-api-key.
    assert.ok(sent.headers.authorization === `Bearer ${KEY}` || sent.headers["x-api-key"] === KEY);
    assert.ok(sent.headers["anthropic-version"]);
    assert.deepEqual(sent.body.tool_choice, { type: "auto" });
    assert.equal(sent.body.system, "sys");
    assert.deepEqual(sent.body.messages[0].content[0], { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } });
    assert.equal(sent.body.messages.length, 3, "beide Tool-Ergebnisse in einer User-Nachricht");
    assert.equal(sent.body.messages[2].content.length, 2);
    assert.equal(sent.body.messages[2].content[1].is_error, true);
  } finally {
    await mock.close();
  }
});

test("Anthropic: Fehler werden auf Codes abgebildet, ohne Key", async () => {
  const mock = await startMock(() => ({
    status: 404,
    body: { type: "error", error: { type: "not_found_error", message: "model: claude-unknown" } },
  }));
  try {
    const provider = createProvider({ type: "anthropic", baseUrl: mock.url, model: "claude-unknown", apiKey: KEY });
    await assert.rejects(provider.chat({ model: "claude-unknown", system: "", messages: [], tools: [], maxTokens: 10 }), (error: ProviderError) => {
      assert.equal(error.code, "not_found");
      assert.ok(!error.message.includes(KEY));
      return true;
    });
  } finally {
    await mock.close();
  }
  assert.throws(() => createProvider({ type: "anthropic", baseUrl: "https://api.anthropic.com", model: "m" }), ProviderError);
});

test("parseProviderConfig: Validierung", () => {
  assert.equal(parseProviderConfig({ type: "anthropic", model: "claude-opus-5-5", apiKey: "k" }).baseUrl, "https://api.anthropic.com");
  assert.throws(() => parseProviderConfig({ type: "gemini", model: "m", baseUrl: "https://x" }));
  assert.throws(() => parseProviderConfig({ type: "openai-compatible", model: "", baseUrl: "https://x" }));
  assert.throws(() => parseProviderConfig({ type: "openai-compatible", model: "m", baseUrl: "file:///etc/passwd" }));
  assert.throws(() => parseProviderConfig({ type: "openai-compatible", model: "m", baseUrl: "http://user:pw@host" }));
  assert.equal(parseProviderConfig({ type: "openai-compatible", model: "m", baseUrl: "http://h/v1", visionModel: " " }).visionModel, undefined);
});

test("Verbindungstest: Tool-Calling + Vision ok", async () => {
  const mock = await startMock((req) => {
    const isVision = JSON.stringify(req.body).includes("image_url");
    const call = isVision
      ? { name: "report_color", arguments: '{"color":"red"}' }
      : { name: "report_status", arguments: '{"status":"ok"}' };
    return { status: 200, body: openaiCompletion({ content: null, tool_calls: [{ id: "c", type: "function", function: call }] }, "tool_calls") };
  });
  try {
    const config = parseProviderConfig({ type: "openai-compatible", baseUrl: mock.url, model: "m", visionModel: "vm" });
    const result = await runConnectionTest(config, createProvider(config));
    assert.equal(result.ok, true);
    assert.equal(result.toolCalling.code, "ok");
    assert.equal(result.vision?.code, "ok");
    assert.equal(result.vision?.model, "vm");
    const chats = mock.requests.filter((r) => r.method === "POST");
    assert.equal(chats[1]!.body.model, "vm");
    assert.ok(chats[1]!.body.messages[1].content[0].image_url.url.startsWith("data:image/png;base64,iVBOR"));
  } finally {
    await mock.close();
  }
});

test("Verbindungstest: Modell ohne Tool-Calling und ohne Bild-Input", async () => {
  const mock = await startMock((req) =>
    JSON.stringify(req.body).includes("image_url")
      ? { status: 400, body: { error: { message: "image input not supported" } } }
      : { status: 200, body: openaiCompletion({ content: "ok" }) },
  );
  try {
    const config = parseProviderConfig({ type: "openai-compatible", baseUrl: mock.url, model: "m" });
    const result = await runConnectionTest(config, createProvider(config));
    assert.equal(result.ok, false);
    assert.equal(result.toolCalling.code, "tool_calling_unsupported");
    assert.equal(result.vision?.code, "vision_unsupported");
  } finally {
    await mock.close();
  }
});

test("Verbindungstest: Auth-Fehler bricht vor dem Bildtest ab", async () => {
  const mock = await startMock(() => ({ status: 401, body: { error: { message: "bad key" } } }));
  try {
    const config = parseProviderConfig({ type: "openai-compatible", baseUrl: mock.url, model: "m", apiKey: KEY });
    const result = await runConnectionTest(config, createProvider(config));
    assert.equal(result.ok, false);
    assert.equal(result.toolCalling.errorCode, "auth");
    assert.equal(result.vision, null);
    assert.equal(mock.requests.length, 1);
  } finally {
    await mock.close();
  }
});

test("Test-PNG ist ein gültiges PNG", () => {
  const png = Buffer.from(RED_PNG_BASE64, "base64");
  assert.equal(png.subarray(1, 4).toString("ascii"), "PNG");
  assert.equal(png.readUInt32BE(16), 32);
});
