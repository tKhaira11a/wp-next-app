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
 * OpenAI-kompatibler Mock-Provider für den Live-Test (scripts/test-vibe-coder.sh).
 * Aufruf: node test/mock-provider.ts <port> <erwarteter-key> [script.json]
 * Verbindungstest: antwortet mit Tool-Calls (report_status / report_color), 401 bei falschem Key.
 * Agent-Runs (Tools nextpress_vibe__*): spielt script.json ab. Schritt n = Anzahl der Assistant-
 * Nachrichten im Request; jeder Schritt {delayMs?, text?, toolCalls?: [{name, arguments}]}. In Argumenten
 * wird "$LAST_ID" durch das letzte "id" aus einem Tool-Ergebnis ersetzt. Mit stream=true als SSE.
 * Gibt pro Anfrage eine Zeile aus: Modell, Bild ja/nein, Key korrekt ja/nein (nie den Key).
 */
import { readFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";

const port = Number(process.argv[2] ?? 18080);
const expectedKey = process.argv[3] ?? "";
const scriptFile = process.argv[4];

interface Step {
  /** Antwort verzögern (Abbruch-Test). */
  delayMs?: number;
  text?: string;
  /** rawArguments: Argument-String unverändert senden (z. B. ungültiges JSON). */
  toolCalls?: Array<{ name: string; arguments?: Record<string, unknown>; rawArguments?: string }>;
}

function loadScript(): Step[] {
  if (!scriptFile) return [];
  try {
    return JSON.parse(readFileSync(scriptFile, "utf8")) as Step[];
  } catch {
    return [];
  }
}

function lastId(messages: Array<{ role: string; content?: unknown }>): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message?.role !== "tool" || typeof message.content !== "string") continue;
    const match = /"id":\s*(\d+)/.exec(message.content);
    if (match) return match[1] ?? "";
  }
  return "";
}

function substitute(value: unknown, id: string): unknown {
  if (typeof value === "string") return value === "$LAST_ID" ? Number(id) : value.replaceAll("$LAST_ID", id);
  if (Array.isArray(value)) return value.map((item) => substitute(item, id));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, substitute(v, id)]));
  }
  return value;
}

async function sendScripted(res: ServerResponse, body: { stream?: boolean; messages: Array<{ role: string; content?: unknown }> }): Promise<void> {
  const step = loadScript()[body.messages.filter((m) => m.role === "assistant").length] ?? { text: "Fertig." };
  if (step.delayMs) await new Promise((resolve) => setTimeout(resolve, step.delayMs));
  if (res.destroyed) return;
  const id = lastId(body.messages);
  const calls = (step.toolCalls ?? []).map((call, index) => ({
    index,
    id: `call_${body.messages.length}_${index}`,
    type: "function",
    function: { name: call.name, arguments: call.rawArguments ?? JSON.stringify(substitute(call.arguments ?? {}, id)) },
  }));
  const finish = calls.length ? "tool_calls" : "stop";
  if (!body.stream) {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ choices: [{ index: 0, finish_reason: finish, message: { role: "assistant", content: step.text ?? null, tool_calls: calls.length ? calls : undefined } }], usage: { prompt_tokens: 10, completion_tokens: 5 } }));
    return;
  }
  res.writeHead(200, { "content-type": "text/event-stream" });
  const chunk = (data: unknown) => res.write(`data: ${JSON.stringify(data)}\n\n`);
  for (const word of (step.text ?? "").split(/(?<= )/)) {
    if (word) chunk({ choices: [{ index: 0, delta: { content: word } }] });
  }
  if (calls.length) chunk({ choices: [{ index: 0, delta: { tool_calls: calls } }] });
  chunk({ choices: [{ index: 0, delta: {}, finish_reason: finish }], usage: { prompt_tokens: 10, completion_tokens: 5 } });
  res.end("data: [DONE]\n\n");
}

createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  const keyOk = req.headers.authorization === `Bearer ${expectedKey}`;
  const hasImage = JSON.stringify(body).includes("data:image/png;base64,");
  const scripted = Array.isArray(body.tools) && body.tools.some((t: { function?: { name?: string } }) => t.function?.name?.startsWith("nextpress_vibe__"));
  console.log(JSON.stringify({ path: req.url, model: body.model, image: hasImage, keyOk, scripted, stream: Boolean(body.stream), messages: body.messages?.length ?? 0, tools: body.tools?.length ?? 0 }));

  res.setHeader("content-type", "application/json");
  if (keyOk && scripted) return sendScripted(res, body);
  if (!keyOk) {
    res.writeHead(401);
    res.end(JSON.stringify({ error: { message: "Incorrect API key provided" } }));
    return;
  }
  const call = hasImage
    ? { name: "report_color", arguments: '{"color":"red"}' }
    : { name: "report_status", arguments: '{"status":"ok"}' };
  res.end(
    JSON.stringify({
      choices: [{ index: 0, finish_reason: "tool_calls", message: { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: call }] } }],
      usage: { prompt_tokens: 1, completion_tokens: 1 },
    }),
  );
}).listen(port, "0.0.0.0", () => console.log(`mock-provider on :${port}`));
