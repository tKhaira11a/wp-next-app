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
import type { ToolDefinition } from "./providers/types.ts";

/** Eintrag aus GET /wp-abilities/v1/abilities (nur die genutzten Felder). */
export interface AbilityInfo {
  name: string;
  label: string;
  description: string;
  input_schema?: unknown;
  meta?: { annotations?: { readonly?: boolean | null } };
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
    definitions.push({ name, description: ability.description, parameters: normalizeSchema(ability.input_schema) });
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
