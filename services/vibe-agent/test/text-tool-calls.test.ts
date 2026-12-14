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
import { createProvider } from "../src/providers/index.ts";
import { recoverToolCalls } from "../src/providers/text-tool-calls.ts";
import { openaiCompletion, startMock } from "./helpers.ts";

const GET_TIME = {
  name: "get_time",
  description: "Uhrzeit einer Stadt",
  parameters: { type: "object", properties: { city: { type: "string" } }, required: ["city"] },
};

test("Ollama/qwen2.5-coder: Tool-Call als Text in content wird erkannt", async () => {
  // Exakt die beobachtete Antwort: Aufruf in message.content, kein tool_calls, finish_reason "stop".
  const mock = await startMock(() => ({
    status: 200,
    body: openaiCompletion({ content: '{"name": "get_time", "arguments": {"city": "Hamburg"}}' }, "stop"),
  }));
  try {
    const provider = createProvider({ type: "openai-compatible", baseUrl: `${mock.url}/v1`, model: "qwen2.5-coder:14b-instruct-q4_K_M" });
    const result = await provider.chat({
      model: "qwen2.5-coder:14b-instruct-q4_K_M",
      system: "s",
      messages: [{ role: "user", content: [{ type: "text", text: "Wie spät ist es in Hamburg?" }] }],
      tools: [GET_TIME],
      maxTokens: 100,
    });
    assert.equal(result.stopReason, "tool_use");
    assert.equal(result.text, "");
    assert.equal(result.toolCalls.length, 1);
    assert.equal(result.toolCalls[0]!.name, "get_time");
    assert.deepEqual(result.toolCalls[0]!.arguments, { city: "Hamburg" });
  } finally {
    await mock.close();
  }
});

test("Unbekannter Tool-Name bleibt Text", async () => {
  const content = '{"name": "delete_everything", "arguments": {}}';
  const mock = await startMock(() => ({ status: 200, body: openaiCompletion({ content }, "stop") }));
  try {
    const provider = createProvider({ type: "openai-compatible", baseUrl: mock.url, model: "m" });
    const result = await provider.chat({ model: "m", system: "s", messages: [{ role: "user", content: [{ type: "text", text: "x" }] }], tools: [GET_TIME], maxTokens: 100 });
    assert.equal(result.stopReason, "end");
    assert.equal(result.text, content);
    assert.deepEqual(result.toolCalls, []);
  } finally {
    await mock.close();
  }
});

test("Varianten: <tool_call>-Tags, Code-Fences, Arrays, Argumente als String", () => {
  const names = ["get_time", "get_weather"];
  const tagged = recoverToolCalls('Ich sehe nach.\n<tool_call>\n{"name": "get_time", "arguments": {"city": "Berlin"}}\n</tool_call>', names);
  assert.equal(tagged?.text, "Ich sehe nach.");
  assert.deepEqual(tagged?.toolCalls.map((c) => [c.name, c.arguments]), [["get_time", { city: "Berlin" }]]);

  const fenced = recoverToolCalls('```json\n{"name": "get_weather", "arguments": "{\\"city\\": \\"Köln\\"}"}\n```', names);
  assert.deepEqual(fenced?.toolCalls[0]?.arguments, { city: "Köln" });

  const array = recoverToolCalls('[{"name": "get_time", "arguments": {"city": "A"}}, {"name": "get_weather", "parameters": {"city": "B"}}]', names);
  assert.deepEqual(array?.toolCalls.map((c) => c.name), ["get_time", "get_weather"]);
  assert.notEqual(array?.toolCalls[0]?.id, array?.toolCalls[1]?.id);

  const nested = recoverToolCalls('{"type": "function", "function": {"name": "get_time", "arguments": {"city": "C"}}}', names);
  assert.equal(nested?.toolCalls[0]?.name, "get_time");

  // qwen2.5-coder (beobachtet): JSON gefolgt von Erklärtext; auch Text davor
  const trailing = recoverToolCalls('{"name": "get_time", "arguments": {}}  **Response:** Once I have the list, I will proceed.', names);
  assert.equal(trailing?.toolCalls[0]?.name, "get_time");
  assert.equal(trailing?.text, "**Response:** Once I have the list, I will proceed.");
  const leading = recoverToolCalls('Zuerst die Zeit: {"name": "get_time", "arguments": {"note": "a } in string"}} danach weiter.', names);
  assert.deepEqual(leading?.toolCalls[0]?.arguments, { note: "a } in string" });
  assert.equal(recoverToolCalls('Beispiel {"city": "x"} und [1, 2]', names), null);

  // qwen2.5-coder (beobachtet): Kommentare und überzählige Kommas im JSON
  const commented = recoverToolCalls('```json\n{\n  "name": "get_time",\n  "arguments": {\n    "city": "Hamburg", // Hauptstadt? nein\n    "url": "http://x.example/a", /* Block */\n  }\n}\n```', names);
  assert.deepEqual(commented?.toolCalls[0]?.arguments, { city: "Hamburg", url: "http://x.example/a" });
  // Erkennbarer, aber kaputter Aufruf → _raw (Agent meldet dem Modell einen Fehler)
  const broken = recoverToolCalls('{"name": "get_time", "arguments": {"city": "Ham', names);
  assert.equal(broken?.toolCalls[0]?.name, "get_time");
  assert.ok(typeof broken?.toolCalls[0]?.arguments._raw === "string");

  // Ability-Name statt Tool-Name (beobachtet: "components-list")
  const vibe = ["nextpress_vibe__components_list", "nextpress_vibe__content_list"];
  for (const alias of ["components-list", "nextpress-vibe/components-list", "nextpress_vibe__components_list"]) {
    assert.equal(recoverToolCalls(`{"name": "${alias}", "arguments": {}}`, vibe)?.toolCalls[0]?.name, "nextpress_vibe__components_list", alias);
  }
  assert.equal(recoverToolCalls('{"name": "list", "arguments": {}}', vibe), null);

  // Kein Tool-Call: normaler Text, JSON ohne Namen, gemischt bekannt/unbekannt, kaputtes JSON
  assert.equal(recoverToolCalls("Hallo! Wie kann ich helfen?", names), null);
  assert.equal(recoverToolCalls('{"city": "Hamburg"}', names), null);
  assert.equal(recoverToolCalls('[{"name": "get_time", "arguments": {}}, {"name": "rm", "arguments": {}}]', names), null);
  assert.equal(recoverToolCalls('{"name": "get_time", "arguments": {}}', []), null);
});

test("Streaming: Text-Tool-Call wird nach dem Stream erkannt", async () => {
  const { createServer } = await import("node:http");
  const server = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const part of ['{"name": "get_', 'time", "arguments": {"city": "Hamburg"}}']) {
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: part } }] })}\n\n`);
    }
    res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`);
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const port = (server.address() as { port: number }).port;
    const provider = createProvider({ type: "openai-compatible", baseUrl: `http://127.0.0.1:${port}/v1`, model: "m" });
    const result = await provider.chat({ model: "m", system: "s", messages: [{ role: "user", content: [{ type: "text", text: "x" }] }], tools: [GET_TIME], maxTokens: 100, onText: () => {} });
    assert.equal(result.stopReason, "tool_use");
    assert.deepEqual(result.toolCalls[0]?.arguments, { city: "Hamburg" });
  } finally {
    server.close();
  }
});
