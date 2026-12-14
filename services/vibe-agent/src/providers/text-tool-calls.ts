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
import type { ToolCall } from "./types.ts";

/**
 * Ausweichlösung für Modelle, die Tool-Aufrufe als Text schreiben statt in `tool_calls`
 * (z. B. qwen2.5-coder über Ollama: `{"name": "...", "arguments": {...}}` in `content`,
 * finish_reason "stop"). Erkannt werden JSON-Objekte (oder Arrays davon)
 *  - in `<tool_call>…</tool_call>`-Tags,
 *  - in Code-Fences (```json … ```),
 *  - sonst als vollständige JSON-Objekte/Arrays irgendwo im Text (qwen2.5-coder hängt oft
 *    Erklärtext an: `{"name": …} **Response:** …`).
 * Nur Objekte mit einem **registrierten** Tool-Namen werden zu Tool-Calls; alles andere bleibt Text.
 * JSON wird tolerant gelesen (Kommentare, Kommas vor schließenden Klammern). Ist ein Aufruf eines
 * registrierten Tools erkennbar, aber nicht lesbar, entsteht ein Tool-Call mit `{_raw}`: der
 * Agent meldet dem Modell dann einen Fehler, statt die Antwort als fertigen Text zu nehmen.
 */
export function recoverToolCalls(text: string, toolNames: readonly string[]): { text: string; toolCalls: ToolCall[] } | null {
  if (!text.trim() || !toolNames.length) return null;
  const known = aliasMap(toolNames);
  const calls: ToolCall[] = [];
  let rest = text;

  const take = (segment: string, json: string): boolean => {
    const found = parseCalls(json, known);
    if (!found) return false;
    for (const call of found) calls.push({ id: `call_text_${calls.length}`, name: call.name, arguments: call.arguments });
    rest = rest.replace(segment, "");
    return true;
  };

  for (const match of text.matchAll(/<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/g)) take(match[0], match[1] ?? "");
  for (const match of text.matchAll(/```(?:json|tool_call)?\s*\n?([\s\S]*?)```/g)) take(match[0], match[1] ?? "");
  if (!calls.length) {
    for (const segment of jsonSegments(text)) take(segment, segment);
  }
  if (!calls.length) {
    const attempted = /"name"\s*:\s*"([^"]{1,100})"/.exec(text);
    const tool = attempted?.[1] ? known.get(aliasKey(attempted[1])) : undefined;
    // Nur wenn der Aufruf unlesbar ist: lesbares JSON mit fremden Tools bleibt Text.
    const readable = jsonSegments(text).some((segment) => segment.includes(attempted?.[1] ?? "\u0000") && parseLenient(segment) !== undefined);
    if (tool && !readable) {
      return { text: "", toolCalls: [{ id: "call_text_0", name: tool, arguments: { _raw: text.slice(0, 2000) } }] };
    }
  }
  if (!calls.length) return null;
  return { text: rest.trim(), toolCalls: calls };
}

function parseCalls(json: string, known: Map<string, string>): Array<{ name: string; arguments: Record<string, unknown> }> | null {
  const data = parseLenient(json);
  if (data === undefined) return null;
  const items = Array.isArray(data) ? data : [data];
  const calls: Array<{ name: string; arguments: Record<string, unknown> }> = [];
  for (const item of items) {
    if (!item || typeof item !== "object") return null;
    const entry = item as Record<string, unknown>;
    // Manche Modelle verschachteln: {"function": {"name", "arguments"}}
    const fn = entry.function && typeof entry.function === "object" ? (entry.function as Record<string, unknown>) : entry;
    const name = typeof fn.name === "string" ? known.get(aliasKey(fn.name)) : undefined;
    if (!name) return null;
    let args: unknown = fn.arguments ?? fn.parameters ?? {};
    if (typeof args === "string") {
      args = parseLenient(args);
      if (args === undefined) return null;
    }
    if (!args || typeof args !== "object" || Array.isArray(args)) return null;
    calls.push({ name, arguments: args as Record<string, unknown> });
  }
  return calls.length ? calls : null;
}

/** Vollständige (klammer-balancierte) JSON-Objekte/Arrays im Text, von links nach rechts. */
function jsonSegments(text: string): string[] {
  const segments: string[] = [];
  let i = 0;
  while (i < text.length) {
    const start = text.slice(i).search(/[[{]/);
    if (start < 0) break;
    const from = i + start;
    const end = balancedEnd(text, from);
    if (end < 0) {
      i = from + 1;
      continue;
    }
    segments.push(text.slice(from, end + 1));
    i = end + 1;
  }
  return segments;
}

export function balancedEnd(text: string, from: number): number {
  let depth = 0;
  let inString = false;
  for (let i = from; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === "\\") i++;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{" || ch === "[") depth++;
    else if (ch === "}" || ch === "]") {
      depth--;
      if (depth === 0) return i;
      if (depth < 0) return -1;
    }
  }
  return -1;
}

/** JSON.parse, bei Fehlern nach Entfernen von Kommentaren und überzähligen Kommas erneut. */
function parseLenient(json: string): unknown {
  try {
    return JSON.parse(json.trim());
  } catch {
    // weiter unten tolerant
  }
  let out = "";
  let inString = false;
  for (let i = 0; i < json.length; i++) {
    const ch = json[i];
    if (inString) {
      out += ch;
      if (ch === "\\") out += json[++i] ?? "";
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
    } else if (ch === "/" && json[i + 1] === "/") {
      while (i < json.length && json[i] !== "\n") i++;
      out += "\n";
    } else if (ch === "/" && json[i + 1] === "*") {
      const end = json.indexOf("*/", i + 2);
      i = end < 0 ? json.length : end + 1;
    } else {
      out += ch;
    }
  }
  out = out.replace(/,(\s*[}\]])/g, "$1");
  try {
    return JSON.parse(out.trim());
  } catch {
    return undefined;
  }
}

/**
 * Modelle schreiben statt des Tool-Namens oft den Ability-Namen ("components-list",
 * "nextpress-vibe/components-list"). Varianten werden nur zugeordnet, wenn sie eindeutig sind.
 */
function aliasMap(toolNames: readonly string[]): Map<string, string> {
  const map = new Map<string, string>();
  const ambiguous = new Set<string>();
  for (const name of toolNames) {
    for (const key of new Set([aliasKey(name), aliasKey(name.replace(/^[a-z0-9_]+__/i, ""))])) {
      if (map.has(key) && map.get(key) !== name) ambiguous.add(key);
      map.set(key, name);
    }
  }
  for (const key of ambiguous) map.delete(key);
  return map;
}

function aliasKey(name: string): string {
  return name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^nextpress_vibe_+/, "");
}
