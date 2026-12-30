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
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { canonicalString, sign } from "../src/hmac.ts";
import { createLogger } from "../src/logger.ts";
import { createProvider, ProviderError, type ChatRequest, type ChatResult, type ProviderAdapter } from "../src/providers/index.ts";
import { createAgentServer } from "../src/server.ts";
import { encodeInput, normalizeSchema, toolNameFor, truncate } from "../src/tools.ts";
import { anthropicMessage, startMock, type RecordedRequest } from "./helpers.ts";

const SECRET = randomBytes(32).toString("hex");
const TOKEN = "run-token-should-never-be-logged";

/* ---------------- Tools ---------------- */

test("Tool-Namen und Schemas", () => {
  assert.equal(toolNameFor("nextpress-vibe/blocks-add"), "nextpress_vibe__blocks_add");
  const schema = normalizeSchema({ type: "object", properties: [], default: [] });
  assert.deepEqual(schema, { type: "object", properties: {} });
  const nested = normalizeSchema({ type: "object", properties: { a: { type: "object", properties: [] } } });
  assert.deepEqual((nested.properties as any).a.properties, {});
  assert.equal(decodeURIComponent(encodeInput({ type: "page", ids: [1, 2], f: { x: true } })), "input[type]=page&input[ids][0]=1&input[ids][1]=2&input[f][x]=true");
  assert.ok(truncate("x".repeat(20), 10).includes("gekürzt"));
});

/* ---------------- Run-Loop über den Server ---------------- */

const abilities = [
  { name: "nextpress-vibe/content-list", label: "Inhalte auflisten", description: "List", input_schema: { type: "object", properties: [] }, meta: { annotations: { readonly: true } } },
  { name: "nextpress-vibe/content-create", label: "Seite anlegen", description: "Create", input_schema: { type: "object", properties: { title: { type: "string" } } }, meta: { annotations: { readonly: false } } },
  { name: "core/get-site-info", label: "Fremd", description: "nicht unser Namespace" },
];

function wpHandler(finishBody: unknown = { changeset: { id: 9, items: [] } }) {
  return (req: RecordedRequest) => {
    if (req.url.startsWith("/wp-json/wp-abilities/v1/abilities?")) return { status: 200, body: abilities };
    if (req.url.startsWith("/wp-json/wp-abilities/v1/abilities/nextpress-vibe/content-list/run")) return { status: 200, body: { items: [{ id: 5 }] } };
    if (req.url.startsWith("/wp-json/wp-abilities/v1/abilities/nextpress-vibe/content-create/run")) {
      return req.body?.input?.title ? { status: 200, body: { ok: true, id: 12 } } : { status: 400, body: { code: "invalid", message: "title fehlt" } };
    }
    if (req.url.endsWith("/messages")) return { status: 200, body: { ok: true } };
    if (req.url.endsWith("/finish")) return { status: 200, body: finishBody };
    return { status: 404, body: {} };
  };
}

async function startAgent(provider: ProviderAdapter, logLines: string[]) {
  const server = createAgentServer({
    secret: SECRET,
    logger: createLogger("debug", (line) => logLines.push(line)),
    runProviderFactory: () => provider,
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = (method: string, path: string, body = "") => {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const nonce = randomBytes(12).toString("hex");
    return fetch(base + path, {
      method,
      headers: {
        "content-type": "application/json",
        "x-npvc-timestamp": timestamp,
        "x-npvc-nonce": nonce,
        "x-npvc-signature": sign(SECRET, canonicalString(timestamp, nonce, method, path, body)),
      },
      body: method === "GET" ? undefined : body,
    });
  };
  return { call, close: () => server.close() };
}

function runStart(runId: number, wpUrl: string, extra: Record<string, unknown> = {}) {
  return JSON.stringify({
    runId,
    conversationId: 1,
    token: TOKEN,
    wpUrl,
    locale: "de_DE",
    user: { displayName: "Test" },
    site: { name: "Site", url: "http://example.test" },
    provider: { type: "openai-compatible", baseUrl: "http://unused.invalid/v1", model: "m" },
    messages: [{ role: "user", content: [{ type: "text", text: "Leg eine Seite an" }] }],
    limits: { maxRounds: 5, maxSeconds: 60 },
    ...extra,
  });
}

async function waitForEnd(call: (m: string, p: string) => Promise<Response>, runId: number) {
  const events: any[] = [];
  let after = 0;
  for (let i = 0; i < 20; i++) {
    const response = await call("GET", `/v1/runs/${runId}/events?mode=poll&after=${after}`);
    const data = (await response.json()) as { events: any[]; done: boolean };
    events.push(...data.events);
    after = data.events.length ? data.events[data.events.length - 1].seq : after;
    if (data.done) return events;
  }
  throw new Error("Run endet nicht");
}

test("Run: Tools über WP mit Run-Token, Events, Speichern, Ende", async () => {
  const wp = await startMock(wpHandler());
  const requests: ChatRequest[] = [];
  const provider: ProviderAdapter = {
    async chat(request): Promise<ChatResult> {
      requests.push(structuredClone({ ...request, signal: undefined, onText: undefined, onReasoning: undefined }));
      const round = requests.length;
      if (round === 1) {
        request.onText?.("Ich ");
        request.onText?.("schaue nach.");
        return { text: "Ich schaue nach.", toolCalls: [{ id: "a", name: "nextpress_vibe__content_list", arguments: { type: "page" } }], stopReason: "tool_use", usage: { inputTokens: 3, outputTokens: 2 } };
      }
      if (round === 2) {
        return { text: "", toolCalls: [{ id: "b", name: "nextpress_vibe__content_create", arguments: {} }, { id: "c", name: "unknown_tool", arguments: {} }], stopReason: "tool_use", usage: { inputTokens: 3, outputTokens: 2 } };
      }
      if (round === 3) {
        return { text: "", toolCalls: [{ id: "d", name: "nextpress_vibe__content_create", arguments: { title: "Über uns" } }], stopReason: "tool_use", usage: { inputTokens: 3, outputTokens: 2 } };
      }
      return { text: "Fertig.", toolCalls: [], stopReason: "end", usage: { inputTokens: 3, outputTokens: 2 } };
    },
  };
  const logs: string[] = [];
  const agent = await startAgent(provider, logs);
  try {
    const start = await agent.call("POST", "/v1/runs", runStart(11, wp.url));
    assert.equal(start.status, 202);
    assert.equal((await agent.call("POST", "/v1/runs", runStart(11, wp.url))).status, 409);
    const events = await waitForEnd(agent.call, 11);

    // Tools: nur eigener Namespace, Systemprompt bleibt gleich
    assert.deepEqual(requests[0]!.tools.map((t) => t.name), ["nextpress_vibe__content_create", "nextpress_vibe__content_list"]);
    assert.ok(requests.every((r) => r.system === requests[0]!.system));
    assert.ok(requests[0]!.system.includes("German"));
    // Fehler gehen ans Modell zurück, es korrigiert sich
    const toolMsgs = requests[2]!.messages.filter((m) => m.role === "tool") as any[];
    assert.ok(toolMsgs.some((m) => m.isError && m.content.includes("title fehlt")));
    assert.ok(toolMsgs.some((m) => m.isError && m.content.includes("Unknown tool")));

    // WP-Aufrufe: lesend per GET mit Query, schreibend per POST, immer mit Run-Token
    const abilityCalls = wp.requests.filter((r) => r.url.includes("/run"));
    assert.equal(abilityCalls[0]!.method, "GET");
    assert.ok(abilityCalls[0]!.url.includes("input%5Btype%5D=page"));
    assert.equal(abilityCalls[1]!.method, "POST");
    assert.ok(wp.requests.every((r) => r.headers.authorization === `NextpressRun ${TOKEN}`));

    // Gespeichert: Ability-Namen (nicht Tool-Namen), Ende mit Status
    const saved = wp.requests.filter((r) => r.url.endsWith("/messages")).flatMap((r) => r.body.messages);
    const call = saved.find((m: any) => m.role === "assistant" && m.parts.some((p: any) => p.type === "tool_call"));
    assert.equal(call.parts.find((p: any) => p.type === "tool_call").name, "nextpress-vibe/content-list");
    const finish = wp.requests.find((r) => r.url.endsWith("/finish"))!;
    assert.equal(finish.body.status, "done");
    assert.equal(finish.body.rounds, 4);
    assert.equal(finish.body.tokensIn, 12);

    // Events
    const types = events.map((e) => e.type);
    assert.equal(types[0], "status");
    assert.ok(events.some((e) => e.type === "text" && e.delta.includes("Ich")));
    assert.ok(events.some((e) => e.type === "tool" && e.phase === "end" && e.label === "Inhalte auflisten" && e.ok));
    assert.ok(events.some((e) => e.type === "tool" && e.phase === "end" && e.ok === false));
    assert.ok(events.some((e) => e.type === "changeset" && e.changeset.id === 9));
    assert.deepEqual(events.at(-1), { type: "end", status: "done", seq: events.at(-1).seq });
    assert.ok(events.every((e, i) => i === 0 || e.seq > events[i - 1].seq));

    // SSE liefert dieselben Events, auch nach dem Ende (Nachladen)
    const sse = await (await agent.call("GET", "/v1/runs/11/events?after=0")).text();
    assert.ok(sse.includes('"type":"end"') && sse.includes("id: 1\n"));
    // Unbekannter Run: sofort Ende
    const unknown = (await (await agent.call("GET", "/v1/runs/999/events?mode=poll&after=0")).json()) as any;
    assert.equal(unknown.done, true);

    assert.ok(!logs.join("\n").includes(TOKEN), "Run-Token im Log");
  } finally {
    agent.close();
    await wp.close();
  }
});

test("Run: Abbruch und Rundenlimit", async () => {
  const wp = await startMock(wpHandler({ changeset: null }));
  const slow: ProviderAdapter = {
    chat: (request) =>
      new Promise((_, reject) => {
        request.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
      }),
  };
  const loop: ProviderAdapter = {
    async chat() {
      return { text: "", toolCalls: [{ id: randomBytes(3).toString("hex"), name: "nextpress_vibe__content_list", arguments: {} }], stopReason: "tool_use", usage: { inputTokens: 1, outputTokens: 1 } };
    },
  };
  const a = await startAgent(slow, []);
  const b = await startAgent(loop, []);
  try {
    assert.equal((await a.call("POST", "/v1/runs", runStart(21, wp.url))).status, 202);
    assert.equal((await a.call("POST", "/v1/runs/21/cancel", "")).status, 202);
    const cancelled = await waitForEnd(a.call, 21);
    assert.equal(cancelled.at(-1).status, "cancelled");

    assert.equal((await b.call("POST", "/v1/runs", runStart(22, wp.url, { limits: { maxRounds: 3, maxSeconds: 60 } }))).status, 202);
    const limited = await waitForEnd(b.call, 22);
    assert.equal(limited.at(-1).status, "failed");
    assert.ok(limited.some((e) => e.type === "error" && e.message.includes("umfangreich")));
    const finishes = wp.requests.filter((r) => r.url.endsWith("/finish")).map((r) => r.body);
    assert.deepEqual(finishes.map((f) => [f.status, f.errorCode]), [["cancelled", ""], ["failed", "max_rounds"]]);
    assert.equal((await a.call("POST", "/v1/runs", "{}")).status, 400);
  } finally {
    a.close();
    b.close();
    await wp.close();
  }
});

/* ---------------- Provider-Streaming ---------------- */

test("OpenAI-kompatibel: Streaming setzt Text und Tool-Calls zusammen", async () => {
  const server = createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (d: unknown) => res.write(`data: ${JSON.stringify(d)}\n\n`);
    chunk({ choices: [{ index: 0, delta: { content: "Hal" } }] });
    chunk({ choices: [{ index: 0, delta: { content: "lo" } }] });
    chunk({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "t1", function: { name: "nextpress_vibe__x", arguments: '{"a":' } }] } }] });
    chunk({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: "1}" } }] } }] });
    chunk({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 7, completion_tokens: 3 } });
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const provider = createProvider({ type: "openai-compatible", baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, model: "m" });
    const deltas: string[] = [];
    const result = await provider.chat({ model: "m", system: "s", messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }], tools: [], maxTokens: 100, onText: (d) => deltas.push(d) });
    assert.deepEqual(deltas, ["Hal", "lo"]);
    assert.equal(result.text, "Hallo");
    assert.deepEqual(result.toolCalls, [{ id: "t1", name: "nextpress_vibe__x", arguments: { a: 1 } }]);
    assert.equal(result.stopReason, "tool_use");
    assert.deepEqual(result.usage, { inputTokens: 7, outputTokens: 3 });
  } finally {
    server.close();
  }
});

test("Anthropic: Rohinhalt (inkl. Thinking) wird im Run unverändert zurückgegeben", async () => {
  const thinking = { type: "thinking", thinking: "", signature: "sig-abc" };
  const mock = await startMock(() => ({
    status: 200,
    body: anthropicMessage([thinking, { type: "tool_use", id: "toolu_1", name: "nextpress_vibe__x", input: {} }], "tool_use"),
  }));
  try {
    const provider = createProvider({ type: "anthropic", baseUrl: mock.url, model: "claude-opus-5-5", apiKey: "k" });
    const base = { model: "claude-opus-5-5", system: "s", tools: [], maxTokens: 100 };
    const first = await provider.chat({ ...base, messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }] });
    await provider.chat({
      ...base,
      messages: [
        { role: "user", content: [{ type: "text", text: "hi" }] },
        { role: "assistant", text: first.text, toolCalls: first.toolCalls, raw: first.raw },
        { role: "tool", toolCallId: "toolu_1", content: "{}" },
      ],
    });
    assert.deepEqual(mock.requests[1]!.body.messages[1].content[0], thinking);
  } finally {
    await mock.close();
  }
});

test("Run: nach einem Tool-Fehler wird einmal nachgehakt, wenn das Modell nur ankündigt", async () => {
  const wp = await startMock(wpHandler());
  const seen: ChatRequest[] = [];
  const provider: ProviderAdapter = {
    async chat(request): Promise<ChatResult> {
      seen.push(structuredClone({ ...request, signal: undefined, onText: undefined, onReasoning: undefined }));
      const usage = { inputTokens: 1, outputTokens: 1 };
      switch (seen.length) {
        case 1:
          return { text: "", toolCalls: [{ id: "a", name: "nextpress_vibe__content_create", arguments: {} }], stopReason: "tool_use", usage };
        case 2:
          return { text: "Ich versuche es erneut …", toolCalls: [], stopReason: "end", usage };
        case 3:
          return { text: "", toolCalls: [{ id: "b", name: "nextpress_vibe__content_create", arguments: { title: "Über uns" } }], stopReason: "tool_use", usage };
        default:
          return { text: "Fertig.", toolCalls: [], stopReason: "end", usage };
      }
    },
  };
  const agent = await startAgent(provider, []);
  try {
    assert.equal((await agent.call("POST", "/v1/runs", runStart(31, wp.url))).status, 202);
    const events = await waitForEnd(agent.call, 31);
    assert.equal(events.at(-1).status, "done");
    assert.equal(seen.length, 4);
    const nudge = seen[2]!.messages.at(-1) as any;
    assert.equal(nudge.role, "user");
    assert.ok(nudge.content[0].text.includes("failed"));
    // Hinweis wird nicht in WP gespeichert
    const saved = wp.requests.filter((r) => r.url.endsWith("/messages")).flatMap((r) => r.body.messages);
    assert.ok(!JSON.stringify(saved).includes("Automatic note"));
    assert.equal(wp.requests.filter((r) => r.url.includes("content-create/run")).length, 2);
  } finally {
    agent.close();
    await wp.close();
  }
});

test("Run: nur gelesen und angekündigt → Nachhaken; reine Textantwort bleibt einfach", async () => {
  const usage = { inputTokens: 1, outputTokens: 1 };
  const script = (steps: ChatResult[]): ProviderAdapter => {
    let i = 0;
    return { chat: async () => steps[Math.min(i++, steps.length - 1)]! };
  };
  const read: ChatResult = { text: "", toolCalls: [{ id: "r", name: "nextpress_vibe__content_list", arguments: {} }], stopReason: "tool_use", usage };
  const announce: ChatResult = { text: "Jetzt ändere ich den Titel.", toolCalls: [], stopReason: "end", usage };
  const write: ChatResult = { text: "", toolCalls: [{ id: "w", name: "nextpress_vibe__content_create", arguments: { title: "x" } }], stopReason: "tool_use", usage };
  const done: ChatResult = { text: "Erledigt.", toolCalls: [], stopReason: "end", usage };
  const question: ChatResult = { text: "Welche Seite meinst du?", toolCalls: [], stopReason: "end", usage };
  const finalWord: ChatResult = { text: "DONE", toolCalls: [], stopReason: "end", usage };

  const cases: Array<[string, ProviderAdapter, number, string[]]> = [
    ["angekündigt → schreibt", script([read, announce, write, done]), 1, ["Jetzt ändere ich den Titel.", "Erledigt."]],
    ["fertig → DONE wird verworfen", script([read, announce, finalWord]), 0, ["Jetzt ändere ich den Titel."]],
    ["Rückfrage → kein Nachhaken", script([read, question]), 0, ["Welche Seite meinst du?"]],
    ["erste Runde nur angekündigt → schreibt", script([announce, write, done]), 1, ["Jetzt ändere ich den Titel.", "Erledigt."]],
    ["leere Antwort (nur Denken) → nachgehakt → schreibt", script([{ text: "", toolCalls: [], stopReason: "end", usage }, write, done]), 1, ["Erledigt."]],
  ];
  let runId = 40;
  for (const [label, provider, writes, texts] of cases) {
    const wp = await startMock(wpHandler());
    const agent = await startAgent(provider, []);
    try {
      runId++;
      assert.equal((await agent.call("POST", "/v1/runs", runStart(runId, wp.url))).status, 202, label);
      const events = await waitForEnd(agent.call, runId);
      assert.equal(events.at(-1).status, "done", label);
      assert.equal(wp.requests.filter((r) => r.url.includes("content-create/run")).length, writes, label);
      const saved = wp.requests.filter((r) => r.url.endsWith("/messages")).flatMap((r) => r.body.messages);
      const savedTexts = saved.flatMap((m: any) => m.parts.filter((p: any) => p.type === "text").map((p: any) => p.text));
      assert.deepEqual(savedTexts, texts, label);
    } finally {
      agent.close();
      await wp.close();
    }
  }
});

test("Run: bleibt die Antwort leer, endet der Run mit Fehlermeldung statt stumm", async () => {
  const usage = { inputTokens: 1, outputTokens: 1 };
  const provider: ProviderAdapter = { chat: async () => ({ text: "", toolCalls: [], stopReason: "end", usage }) };
  const wp = await startMock(wpHandler());
  const agent = await startAgent(provider, []);
  try {
    assert.equal((await agent.call("POST", "/v1/runs", runStart(51, wp.url))).status, 202);
    const events = await waitForEnd(agent.call, 51);
    assert.equal(events.at(-1).status, "failed");
    assert.ok(events.some((e: any) => e.type === "error" && e.message.includes("keine Antwort")));
  } finally {
    agent.close();
    await wp.close();
  }
});

test("Run: Provider-Fehler zeigt klare Meldung plus Originalmeldung, WP bekommt beides", async () => {
  const provider: ProviderAdapter = {
    chat: async () => {
      throw new ProviderError("bad_request", "HTTP 400: Your credit balance is too low to access the Anthropic API. (invalid_request_error)", 400);
    },
  };
  const wp = await startMock(wpHandler());
  const agent = await startAgent(provider, []);
  try {
    assert.equal((await agent.call("POST", "/v1/runs", runStart(52, wp.url))).status, 202);
    const events = await waitForEnd(agent.call, 52);
    const error = events.find((e: any) => e.type === "error");
    assert.match(error.message, /Guthaben/);
    assert.match(error.detail, /credit balance is too low/);
    const finish = wp.requests.find((r) => r.url.endsWith("/finish"))!;
    assert.equal(finish.body.errorCode, "provider_billing");
    assert.match(finish.body.userDetail, /credit balance/);
  } finally {
    agent.close();
    await wp.close();
  }
});
