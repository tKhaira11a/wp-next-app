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
 * Manifest-Entwurf aus der Analyse (Props → Felder). Die AI ergänzt Beschreibung, Labels und
 * whenToUse; geprüft wird das Ergebnis erst vom Generator (Schema, Namen, Kollisionen).
 */

import type { ComponentCandidate, PropInfo } from "./analyze.ts";
import type { EditorBlock } from "./editor.ts";

/** Meta-Keys, die PHP/WP nicht verträgt (Gegenstück: $defs.metaKey im Manifest-Schema). */
const RESERVED_KEYS = new Set([
  "attributes", "class", "function", "list", "array", "echo", "print", "new", "default", "switch", "case", "return", "static",
  "global", "public", "private", "protected", "abstract", "interface", "trait", "namespace", "use", "match", "fn",
]);

export function kebab(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1-$2")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase()
    .replace(/^[^a-z]+/, "");
}

export function snake(name: string): string {
  return kebab(name).replace(/-/g, "_");
}

export function camel(slug: string): string {
  return slug.replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase());
}

export function pascal(slug: string): string {
  const c = camel(slug);
  return c.charAt(0).toUpperCase() + c.slice(1);
}

function humanize(name: string): string {
  const words = kebab(name).replace(/-/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function metaKey(prop: string): string {
  let key = snake(prop) || "value";
  if (RESERVED_KEYS.has(key)) key += "_value";
  return key;
}

function fieldDefault(prop: PropInfo): unknown {
  if (prop.default !== undefined) return prop.default;
  switch (prop.field?.type) {
    case "number":
      return 0;
    case "boolean":
      return false;
    case "enum":
      return prop.field.options?.[0] ?? "";
    default:
      return "";
  }
}

export interface DraftOptions {
  slug?: string;
  displayName?: string;
  description?: string;
  whenToUse?: string;
}

/** Erzeugt ein Manifest im Format von components/<slug>/component.manifest.json. */
export function draftManifest(entry: ComponentCandidate, options: DraftOptions = {}): Record<string, unknown> {
  const slug = (options.slug ?? kebab(entry.name)).slice(0, 40).replace(/-+$/, "") || "component";
  const cptSlug = snake(slug).slice(0, 20).replace(/_+$/, "");
  const fields: Record<string, unknown>[] = [];
  const props: Record<string, { field: string }> = {};
  const example: Record<string, unknown> = {};
  for (const prop of entry.props) {
    if (!prop.field) continue;
    const key = metaKey(prop.name);
    const field: Record<string, unknown> = {
      key,
      type: prop.field.type,
      label: prop.doc?.slice(0, 80) || humanize(prop.name),
      default: fieldDefault(prop),
    };
    if (!prop.optional) field.required = true;
    if (prop.field.type === "enum") field.options = (prop.field.options ?? []).map((value) => ({ value, label: value }));
    fields.push(field);
    props[prop.name] = { field: key };
    if (prop.default !== undefined) example[key] = prop.default;
  }
  return {
    manifestVersion: 1,
    slug,
    version: "1.0.0",
    displayName: options.displayName ?? humanize(entry.name),
    blockName: `nextpress-block/${slug}`,
    description: options.description ?? "",
    whenToUse: options.whenToUse ?? "",
    cpt: { slug: cptSlug, graphqlSingleName: camel(slug) },
    token: { name: pascal(slug), style: "plain" },
    fields,
    supports: { html: false },
    editor: fields.length ? { labelField: String(fields[0]!.key) } : {},
    render: { factory: true, component: { file: entry.file, export: entry.export }, props },
    example,
  };
}

const META_KEY = /^[a-z][a-z0-9_]*$/;

/** Block-Attribut zu einem Meta-Key: gleich, camelCase oder ohne Präfix (stack_title → title). */
function attributeFor(key: string, attributes: readonly string[]): string | null {
  const candidates = [key, camel(key.replace(/_/g, "-")), camel(key.split("_").slice(1).join("-"))];
  return candidates.find((candidate) => candidate && attributes.includes(candidate) && !["cptId", "instanceId", "style", "className"].includes(candidate)) ?? null;
}

/**
 * Manifest-Entwürfe für eigenen Gutenberg-Code (ein Manifest je Block). Eltern/Kind kommen aus
 * block.json "parent". Die AI prüft Labels, Typen und render.props; die Konsistenz zum Code
 * (Meta-Felder, CPT, Token) prüft /validate.
 */
export function draftBlockManifests(blocks: readonly EditorBlock[], entry: ComponentCandidate | null): Record<string, unknown>[] {
  const byName = new Map(blocks.filter((b) => b.name).map((b) => [b.name!, b]));
  return blocks.filter((b) => b.name?.startsWith("nextpress-block/")).map((block) => {
    const slug = block.name!.slice("nextpress-block/".length);
    const child = blocks.find((candidate) => candidate.parent.includes(block.name!));
    const parent = block.parent.find((name) => byName.has(name));
    const fields: Record<string, unknown>[] = [];
    const extraMeta: Record<string, string> = {};
    let idsMetaKey: string | null = null;
    for (const key of block.metaKeys) {
      if (key === "attributes") continue;
      if (child && !idsMetaKey && /(items|ids|children|_list)$/.test(key)) {
        idsMetaKey = key;
        continue;
      }
      const attribute = attributeFor(key, block.attributes);
      if (!META_KEY.test(key) || RESERVED_KEYS.has(key) || !attribute) {
        extraMeta[key] = "string";
        continue;
      }
      fields.push({ key, ...(attribute !== camel(key.replace(/_/g, "-")) && { attribute }), type: "string", label: humanize(attribute), default: "" });
    }
    const idsAttribute = child ? block.attributes.find((name) => /(items|ids|skills|children|entries)$/i.test(name) && name !== "instanceId") : undefined;
    const manifest: Record<string, unknown> = {
      manifestVersion: 1,
      slug,
      version: "1.0.0",
      displayName: block.title ?? humanize(slug),
      blockName: block.name,
      description: "",
      whenToUse: "",
      ...(parent && { parent }),
      cpt: { slug: (block.cptSlugs[0] ?? snake(slug)).slice(0, 20), graphqlSingleName: camel(slug) },
      token: { name: block.tokens[0] ?? pascal(slug), style: "plain" },
      fields,
      ...(child && idsMetaKey && { children: { block: child.name, idsMetaKey, ...(idsAttribute && { idsAttribute }) } }),
      block: { root: block.root, dir: block.dir, ...(Object.keys(extraMeta).length && { extraMeta }) },
      supports: { html: false },
      render: parent || !entry ? { factory: false } : { factory: true, component: { file: entry.file, export: entry.export }, props: {} },
    };
    return manifest;
  });
}
