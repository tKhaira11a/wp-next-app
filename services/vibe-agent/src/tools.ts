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
import { balancedEnd } from "./providers/text-tool-calls.ts";
import type { ToolDefinition } from "./providers/types.ts";

/** Eintrag aus GET /wp-abilities/v1/abilities (nur die genutzten Felder). */
export interface AbilityInfo {
  name: string;
  label: string;
  description: string;
  input_schema?: unknown;
  meta?: { annotations?: { readonly?: boolean | null }; npvc_model_schema?: unknown };
}

export const ABILITY_NAMESPACE = "nextpress-vibe/";

/** Provider verlangen ^[a-zA-Z0-9_-]{1,64}$: "nextpress-vibe/blocks-add" → "nextpress_vibe__blocks_add". */
export function toolNameFor(ability: string): string {
  return ability.replace("/", "__").replace(/-/g, "_").slice(0, 64);
}

/** WP liefert leere `properties` als [] (PHP-Array); Provider erwarten ein Objekt. */
export function normalizeSchema(schema: unknown): Record<string, unknown> {
  const fix = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(fix);
    if (!value || typeof value !== "object") return value;
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (key === "properties" && Array.isArray(entry) && entry.length === 0) out[key] = {};
      else out[key] = fix(entry);
    }
    return out;
  };
  const base = schema && typeof schema === "object" && !Array.isArray(schema) ? (fix(schema) as Record<string, unknown>) : {};
  // Ein Default auf oberster Ebene ist für WP gedacht (leere Eingabe), nicht fürs Modell.
  delete base.default;
  return { ...base, type: "object", properties: base.properties ?? {} };
}

export interface ToolSet {
  definitions: ToolDefinition[];
  /** Tool-Name → Ability */
  byTool: Map<string, AbilityInfo>;
}

export function buildToolSet(abilities: AbilityInfo[]): ToolSet {
  const byTool = new Map<string, AbilityInfo>();
  const definitions: ToolDefinition[] = [];
  for (const ability of abilities) {
    if (!ability.name.startsWith(ABILITY_NAMESPACE)) continue;
    const name = toolNameFor(ability.name);
    byTool.set(name, ability);
    // Strenges Schema (Block-Namen/Felder als enum) fürs Modell, sonst das Eingabe-Schema der Ability.
    const schema = ability.meta?.npvc_model_schema ?? ability.input_schema;
    definitions.push({ name, description: ability.description, parameters: normalizeSchema(schema) });
  }
  definitions.sort((a, b) => a.name.localeCompare(b.name));
  return { definitions, byTool };
}

/** Query-String in PHP-Klammernotation (input[a][0][b]=…) für lesende Abilities (GET). */
export function encodeInput(input: Record<string, unknown>, prefix = "input"): string {
  const pairs: string[] = [];
  const walk = (key: string, value: unknown) => {
    if (value === null || value === undefined) return;
    if (Array.isArray(value)) {
      value.forEach((item, index) => walk(`${key}[${index}]`, item));
    } else if (typeof value === "object") {
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) walk(`${key}[${k}]`, v);
    } else {
      pairs.push(`${encodeURIComponent(key)}=${encodeURIComponent(typeof value === "boolean" ? (value ? "true" : "false") : String(value))}`);
    }
  };
  for (const [k, v] of Object.entries(input)) walk(`${prefix}[${k}]`, v);
  return pairs.join("&");
}

/** Tool-Ergebnisse begrenzen: große JSON-Antworten kosten Tokens und Kontext. */
export function truncate(text: string, max = 12_000): string {
  return text.length <= max ? text : `${text.slice(0, max)}\n…[gekürzt, ${text.length - max} Zeichen ausgelassen]`;
}

/**
 * Manche Modelle (z. B. qwen3.5 über Ollama) liefern verschachtelte Argumente als JSON-String:
 * `"blocks": "[{…}]"`. Erwartet das Schema dort ein Array bzw. Objekt und lässt sich der String
 * genau als solches lesen, wird er umgewandelt. Alles andere bleibt unverändert (WP validiert).
 */
export function coerceArguments(value: unknown, schema: unknown): unknown {
  if (!schema || typeof schema !== "object") return value;
  const s = schema as Record<string, unknown>;
  const expected = schemaType(s);
  if (typeof value === "string" && (expected === "array" || expected === "object")) {
    const parsed = parseJsonString(value, expected);
    return parsed ? coerceArguments(parsed.value, schema) : value;
  }
  if (Array.isArray(value) && expected === "array" && s.items) {
    return value.map((item) => coerceArguments(item, s.items));
  }
  if (value && typeof value === "object" && !Array.isArray(value) && expected === "object") {
    const properties = (s.properties ?? {}) as Record<string, unknown>;
    const variant = variantFor(s, value as Record<string, unknown>);
    const props = variant ? ((variant.properties ?? {}) as Record<string, unknown>) : properties;
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      const expectedChild = props[key] ? schemaType(props[key] as Record<string, unknown>) : undefined;
      if (typeof entry === "string" && (expectedChild === "array" || expectedChild === "object")) {
        const parsed = parseJsonString(entry, expectedChild);
        if (parsed) {
          out[key] = coerceArguments(parsed.value, props[key]);
          // Angehängte Schlüssel des Elternobjekts (`…], "template": "x"}`) übernehmen, wenn bekannt.
          for (const [extraKey, extraValue] of Object.entries(parsed.extra)) {
            if (props[extraKey] && !(extraKey in (value as Record<string, unknown>))) out[extraKey] = coerceArguments(extraValue, props[extraKey]);
          }
          continue;
        }
      }
      out[key] = props[key] ? coerceArguments(entry, props[key]) : entry;
    }
    return out;
  }
  return value;
}

function schemaType(schema: Record<string, unknown>): string | undefined {
  if (typeof schema.type === "string") return schema.type;
  const variants = (schema.anyOf ?? schema.oneOf) as Array<Record<string, unknown>> | undefined;
  if (Array.isArray(variants) && variants.length) {
    const types = new Set(variants.map((v) => v?.type));
    if (types.size === 1) return [...types][0] as string;
  }
  return undefined;
}

/** Passende anyOf-Variante eines Block-Knotens (über `block`-enum), sonst null. */
function variantFor(schema: Record<string, unknown>, value: Record<string, unknown>): Record<string, unknown> | null {
  const variants = (schema.anyOf ?? schema.oneOf) as Array<Record<string, unknown>> | undefined;
  if (!Array.isArray(variants)) return null;
  for (const variant of variants) {
    const block = ((variant.properties ?? {}) as Record<string, Record<string, unknown>>).block;
    if (Array.isArray(block?.enum) && block.enum.includes(value.block)) return variant;
  }
  return null;
}

/**
 * Liest ein Array/Objekt aus einem String. Steht danach noch `, "key": value…}` (Rest des
 * Aufrufs, den der Tool-Parser mit in das Feld gesteckt hat), kommt das als `extra` zurück.
 */
function parseJsonString(raw: string, expected: "array" | "object"): { value: unknown; extra: Record<string, unknown> } | null {
  const text = raw.trim();
  if (!text.startsWith(expected === "array" ? "[" : "{")) return null;
  const end = balancedEnd(text, 0);
  if (end < 0) return null;
  let value: unknown;
  try {
    value = JSON.parse(text.slice(0, end + 1));
  } catch {
    return null;
  }
  if (expected === "array" ? !Array.isArray(value) : value === null || typeof value !== "object" || Array.isArray(value)) return null;
  let extra: Record<string, unknown> = {};
  const rest = text.slice(end + 1).trim();
  // Überzählige schließende Klammern am Ende (beobachtet: `…}]}]` + `}`) ignorieren.
  if (rest && /^[\]}\s,]*$/.test(rest)) return { value, extra };
  if (rest) {
    // Nur `, "key": …` gilt als Rest des Aufrufs; anderes Anhängsel → String nicht anfassen.
    if (!/^,\s*"/.test(rest)) return null;
    const object = "{" + rest.replace(/^,\s*/, "");
    const close = balancedEnd(object, 0);
    try {
      const parsed: unknown = close > 0 ? JSON.parse(object.slice(0, close + 1)) : null;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) extra = parsed as Record<string, unknown>;
    } catch {
      // Rest unlesbar: das gültige Array/Objekt davor trotzdem verwenden.
    }
  }
  return { value, extra };
}

/**
 * Nach coerceArguments: steht dort, wo das Schema ein Array/Objekt erwartet, noch Text, der wie
 * JSON beginnt, war das JSON des Modells kaputt. Liefert eine Fehlermeldung mit der Stelle, statt
 * WP mit dem String zu füttern (WP meldet sonst nur „blocks[0] is not of type object“).
 */
export function malformedJsonError(args: Record<string, unknown>, schema: unknown): string | null {
  const props = (schema && typeof schema === "object" ? ((schema as Record<string, unknown>).properties ?? {}) : {}) as Record<string, Record<string, unknown>>;
  for (const [key, value] of Object.entries(args)) {
    if (typeof value !== "string" || !props[key]) continue;
    const expected = schemaType(props[key]!);
    const trimmed = value.trim();
    if (!((expected === "array" && trimmed.startsWith("[")) || (expected === "object" && trimmed.startsWith("{")))) continue;
    let where = "";
    try {
      JSON.parse(trimmed);
    } catch (error) {
      const match = /position (\d+)/.exec((error as Error).message);
      if (match) {
        const at = Number(match[1]);
        where = ` Invalid JSON near: …${trimmed.slice(Math.max(0, at - 80), at)} <-- HERE ${trimmed.slice(at, at + 30)}…`;
      }
    }
    return `Parameter "${key}" must be a JSON ${expected}, but it arrived as text that is not valid JSON (brackets do not match).${where} Send "${key}" again as a real ${expected}, check that every { and [ is closed in the right order, and if it is long, send fewer blocks per call (e.g. content-create with the first blocks, then blocks-add for the rest).`;
  }
  return null;
}
