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
import { OpenAICompatibleAdapter } from "../src/providers/openai-compatible.ts";
import { stripThinking, ThinkStreamFilter } from "../src/providers/think-filter.ts";
import { buildToolSet, coerceArguments, malformedJsonError } from "../src/tools.ts";
import { openaiCompletion } from "./helpers.ts";

type Sent = { body: Record<string, unknown> };

function fakeFetch(respond: () => Response, sent: Sent[]): typeof fetch {
  return (async (_url: string, init: RequestInit) => {
    sent.push({ body: JSON.parse(String(init.body)) });
    return respond();
  }) as unknown as typeof fetch;
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}

function sse(chunks: Array<Record<string, unknown>>): Response {
  const text = chunks.map((delta, i) => `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: i === chunks.length - 1 ? (delta.tool_calls ? "tool_calls" : "stop") : null }] })}\n\n`).join("") + "data: [DONE]\n\n";
  return new Response(text, { status: 200, headers: { "content-type": "text/event-stream" } });
}

const tools = [{ name: "get_time", description: "d", parameters: { type: "object", properties: { city: { type: "string" } } } }];
const base = { model: "qwen3.5:9b", system: "s", messages: [{ role: "user" as const, content: [{ type: "text" as const, text: "Wie spät ist es in Hamburg?" }] }], tools, maxTokens: 100 };

test("Thinking: Ollama-Antwort mit reasoning-Feld und nativem Tool-Call (wie qwen3.5 gemessen)", async () => {
  const sent: Sent[] = [];
  let reasoned = 0;
  const adapter = new OpenAICompatibleAdapter(
    { type: "openai-compatible", baseUrl: "http://x/v1", model: "qwen3.5:9b" },
    {
      fetchImpl: fakeFetch(
        () =>
          json(
            openaiCompletion(
              {
                content: "",
                reasoning: 'The user is asking for the current time in Hamburg. {"name": "get_time"}',
                tool_calls: [{ id: "call_r0szvirl", index: 0, type: "function", function: { name: "get_time", arguments: '{"city":"Hamburg"}' } }],
              },
              "tool_calls",
            ),
          ),
        sent,
      ),
    },
  );
  const result = await adapter.chat({ ...base, onReasoning: () => reasoned++ });
  assert.equal(result.text, "");
  assert.deepEqual(result.toolCalls, [{ id: "call_r0szvirl", name: "get_time", arguments: { city: "Hamburg" } }]);
  assert.ok(reasoned > 0);
  assert.equal(sent[0]!.body.reasoning_effort, undefined, "ohne Einstellung kein Parameter");
});

test("Thinking: Reasoning im Stream erscheint nicht als Text und stört kein Tool-Call-Parsing", async () => {
  const deltas: string[] = [];
  let reasoned = 0;
  const adapter = new OpenAICompatibleAdapter(
    { type: "openai-compatible", baseUrl: "http://x/v1", model: "m" },
    {
      fetchImpl: fakeFetch(
        () =>
          sse([
            { role: "assistant", content: "", reasoning: "Thinking" },
            { content: "", reasoning: ' about {"name": "get_time", "arguments": {}}' },
            { content: "Hallo!" },
          ]),
        [],
      ),
    },
  );
  const result = await adapter.chat({ ...base, onText: (d) => deltas.push(d), onReasoning: () => reasoned++ });
  assert.equal(result.text, "Hallo!");
  assert.deepEqual(result.toolCalls, []);
  assert.equal(deltas.join(""), "Hallo!");
  assert.ok(reasoned >= 2);
});

test("Thinking: <think>-Tags im content (über Chunks verteilt) werden entfernt", async () => {
  const deltas: string[] = [];
  const adapter = new OpenAICompatibleAdapter(
    { type: "openai-compatible", baseUrl: "http://x/v1", model: "m" },
    {
      fetchImpl: fakeFetch(
        () => sse([{ content: "<thi" }, { content: 'nk>Ich rufe {"name": "get_time", "arguments": {"city": "Kiel"}} auf</th' }, { content: "ink>\n\nGleich." }]),
        [],
      ),
    },
  );
  const result = await adapter.chat({ ...base, onText: (d) => deltas.push(d) });
  assert.equal(result.text, "Gleich.");
  assert.equal(deltas.join(""), "Gleich.");
  assert.deepEqual(result.toolCalls, [], "JSON im Denk-Text ist kein Tool-Call");
});

test("Thinking: Text-Tool-Call nach <think>-Block wird weiter erkannt", async () => {
  const adapter = new OpenAICompatibleAdapter(
    { type: "openai-compatible", baseUrl: "http://x/v1", model: "m" },
    { fetchImpl: fakeFetch(() => json(openaiCompletion({ content: '<think>hmm {"name": "other"}</think>{"name": "get_time", "arguments": {"city": "Hamburg"}}' })), []) },
  );
  const result = await adapter.chat(base);
  assert.deepEqual(result.toolCalls.map((c) => [c.name, c.arguments]), [["get_time", { city: "Hamburg" }]]);
});

test("Thinking: Einstellung an/aus wird als reasoning_effort gesendet", async () => {
  for (const [thinking, expected] of [["off", "none"], ["on", "medium"]] as const) {
    const sent: Sent[] = [];
    const adapter = new OpenAICompatibleAdapter(
      { type: "openai-compatible", baseUrl: "http://x/v1", model: "m", thinking },
      { fetchImpl: fakeFetch(() => json(openaiCompletion({ content: "ok" })), sent) },
    );
    await adapter.chat(base);
    assert.equal(sent[0]!.body.reasoning_effort, expected, thinking);
  }
});

test("Thinking: stripThinking und Stream-Filter decken Randfälle ab", () => {
  assert.deepEqual(stripThinking("Antwort"), { text: "Antwort", hadThinking: false });
  assert.equal(stripThinking("Denken ohne Anfang</think>\n Antwort").text, "Antwort");
  assert.equal(stripThinking("Antwort <think>abgeschnitten").text, "Antwort ");
  const filter = new ThinkStreamFilter();
  const out = ["a <", "b> c <", "think", ">x</think> d"].map((c) => filter.push(c).visible).join("") + filter.flush();
  assert.equal(out, "a <b> c  d");
});

test("Tools: strenges Modell-Schema aus meta ersetzt das Eingabe-Schema", () => {
  const strict = { type: "object", properties: { blocks: { type: "array", items: { anyOf: [{ type: "object", properties: { block: { type: "string", enum: ["core/paragraph"] } } }] } } } };
  const set = buildToolSet([
    { name: "nextpress-vibe/content-create", label: "", description: "d", input_schema: { type: "object", properties: { blocks: { type: "array" } } }, meta: { npvc_model_schema: strict } },
    { name: "nextpress-vibe/content-list", label: "", description: "d", input_schema: { type: "object", properties: [] } },
  ]);
  assert.deepEqual(set.definitions.find((d) => d.name === "nextpress_vibe__content_create")!.parameters, strict);
  assert.deepEqual(set.definitions.find((d) => d.name === "nextpress_vibe__content_list")!.parameters, { type: "object", properties: {} });
});

test("Tools: verschachtelte Argumente als JSON-String werden nach Schema umgewandelt (qwen3.5)", () => {
  const schema = {
    type: "object",
    properties: {
      post_id: { type: "integer" },
      title: { type: "string" },
      blocks: {
        type: "array",
        items: {
          anyOf: [
            { type: "object", properties: { block: { type: "string", enum: ["core/paragraph"] }, content: { type: "string" } } },
            { type: "object", properties: { block: { type: "string", enum: ["nextpress-block/timeline-container"] }, children: { type: "array", items: { type: "object" } } } },
          ],
        },
      },
    },
  };
  const out = coerceArguments(
    { post_id: 119, title: "[nicht umwandeln]", blocks: '[{"block": "nextpress-block/timeline-container", "children": "[{\\"block\\": \\"x\\"}]"}]' },
    schema,
  );
  assert.deepEqual(out, { post_id: 119, title: "[nicht umwandeln]", blocks: [{ block: "nextpress-block/timeline-container", children: [{ block: "x" }] }] });
  assert.deepEqual(coerceArguments({ blocks: "[kaputt" }, schema), { blocks: "[kaputt" });
  assert.deepEqual(coerceArguments({ blocks: '{"block": "core/paragraph"}' }, schema), { blocks: '{"block": "core/paragraph"}' }, "Objekt statt Array bleibt");
});

test("Tools: String mit angehängtem Rest des Aufrufs (Ollama-Parser bei qwen3.5) wird aufgeteilt", () => {
  const schema = {
    type: "object",
    properties: { title: { type: "string" }, template: { type: "string" }, blocks: { type: "array", items: { type: "object" } } },
  };
  // gekürzt aus Run 43
  const raw = '[{"block": "nextpress-block/hero", "fields": {"headline": "Willkommen"}}, {"block": "core/paragraph", "content": "Mit Produkten an der Spitze."}], "template": "nextpress"}';
  assert.deepEqual(coerceArguments({ title: "Über uns", blocks: raw }, schema), {
    title: "Über uns",
    blocks: [{ block: "nextpress-block/hero", fields: { headline: "Willkommen" } }, { block: "core/paragraph", content: "Mit Produkten an der Spitze." }],
    template: "nextpress",
  });
  // gekürzt aus Run 44: Rest endet auf "},"
  assert.deepEqual(coerceArguments({ blocks: '[{"block": "core/paragraph", "content": "a"}], "excerpt": "Kurz."},' }, { type: "object", properties: { excerpt: { type: "string" }, blocks: { type: "array" } } }), {
    blocks: [{ block: "core/paragraph", content: "a" }],
    excerpt: "Kurz.",
  });
  assert.deepEqual(coerceArguments({ blocks: '[1] und Text' }, schema), { blocks: "[1] und Text" }, "freier Text danach: nicht anfassen");
  // Unbekannte bzw. schon gesetzte Schlüssel aus dem Rest werden nicht übernommen.
  assert.deepEqual(coerceArguments({ template: "default", blocks: '[], "template": "nextpress", "evil": 1}' }, schema), { template: "default", blocks: [] });
});

test("Tools: überzählige Klammern am Ende werden toleriert, echte Strukturfehler klar gemeldet (Runs 45–57)", () => {
  const schema = { type: "object", properties: { blocks: { type: "array", items: { type: "object" } } } };
  assert.deepEqual(coerceArguments({ blocks: '[{"block": "core/paragraph", "content": "a"}]}]' }, schema), { blocks: [{ block: "core/paragraph", content: "a" }] });
  const broken = { blocks: '[{"block": "nextpress-block/timeline-item", "innerBlocks": [{"block": "core/paragraph"}]}, "position": 0}]' };
  const coerced = coerceArguments(broken, schema) as Record<string, unknown>;
  assert.equal(typeof coerced.blocks, "string");
  const message = malformedJsonError(coerced, schema);
  assert.ok(message?.includes('Parameter "blocks" must be a JSON array'));
  assert.ok(message?.includes("<-- HERE"));
  assert.equal(malformedJsonError({ blocks: [] }, schema), null);
  assert.equal(malformedJsonError({ title: "[Entwurf]" }, { type: "object", properties: { title: { type: "string" } } }), null);
});

test("OpenAI-kompatibel: leere Assistant-Antwort (nur Denken) wird nicht als content null zurückgeschickt", async () => {
  const sent: Sent[] = [];
  const adapter = new OpenAICompatibleAdapter(
    { type: "openai-compatible", baseUrl: "http://x/v1", model: "m" },
    { fetchImpl: fakeFetch(() => json(openaiCompletion({ content: "ok" })), sent) },
  );
  await adapter.chat({
    ...base,
    messages: [
      base.messages[0]!,
      { role: "assistant", text: "", toolCalls: [{ id: "c1", name: "get_time", arguments: {} }] },
      { role: "tool", toolCallId: "c1", content: "{}" },
      { role: "assistant", text: "", toolCalls: [] },
      { role: "user", content: [{ type: "text", text: "weiter" }] },
    ],
  });
  const wire = sent[0]!.body.messages as Array<Record<string, unknown>>;
  assert.equal(wire.length, 5, "System + 4 (leere Antwort entfernt)");
  assert.ok(wire.every((m) => m.content !== null));
});
