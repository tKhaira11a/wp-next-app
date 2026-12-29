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

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const Ajv2020 = require("ajv/dist/2020").default;

export type FieldType = "string" | "text" | "richtext" | "number" | "boolean" | "url" | "media" | "enum" | "color";
export type MetaType = "string" | "number" | "boolean";

export interface ManifestField {
  key: string;
  attribute?: string;
  type: FieldType;
  metaType?: MetaType;
  label: string;
  help?: string;
  default?: unknown;
  required?: boolean;
  min?: number;
  max?: number;
  step?: number;
  options?: Array<{ value: string; label: string }>;
  control?: string;
}

export type PropSource =
  | { field: string }
  | { const: unknown }
  | { innerContent: true }
  | { children: { map?: Record<string, { field: string } | { innerContent: true } | { const: unknown }> } };

export interface Manifest {
  /** Version des Paket-Vertrags (COMPONENT-PACKAGE-SPEC.md). */
  specVersion?: 1;
  /** Veraltet: früherer Name von specVersion. */
  manifestVersion?: 1;
  slug: string;
  version?: string;
  displayName: string;
  blockName: string;
  description: string;
  whenToUse?: string;
  category?: string;
  parent?: string;
  cpt: { slug: string; graphqlSingleName: string; graphqlPluralName?: string; label?: string };
  token: { name: string; style?: "plain" | "wrapped" };
  fields: ManifestField[];
  children?: { block: string; idsMetaKey: string; idsAttribute?: string; min?: number; max?: number };
  innerContent?: { contentMetaKey: string; idsMetaKey?: string; allowedBlocks?: string[] | null };
  supports?: Record<string, unknown>;
  editor?: { labelField?: string; previewFields?: string[] };
  /** Eigener Gutenberg-Block-Code aus dem Upload (statt generiertem Editor). */
  block?: { root: string; dir: string; extraMeta?: Record<string, MetaType> };
  render: {
    factory: boolean;
    mapper?: string;
    component?: { file: string; export: string };
    props?: Record<string, PropSource>;
    wrapperClassName?: string;
  };
  dependencies?: Record<string, string>;
  example?: Record<string, unknown>;
  legacy?: { extraAttributes?: Record<string, unknown>; textdomain?: string; blockVersion?: string; icon?: string; attributeOrder?: string[] };
}

/** Normalisiertes Feld: alle abgeleiteten Namen sind explizit. */
export interface NormalizedField extends ManifestField {
  attribute: string;
  metaType: MetaType;
  attributeType: "string" | "number" | "boolean";
  graphqlField: string;
}

export interface LoadedManifest {
  manifest: Manifest;
  dir: string;
  /** Dateien unter src/ für Next.js (ohne Editor-Code aus block.root). */
  srcFiles: string[];
  fields: NormalizedField[];
  /** Nur bei manifest.block: Editor-Dateien (relativ zu src/) und die gelesene block.json. */
  customBlock?: CustomBlock;
}

export interface CustomBlock {
  root: string;
  dir: string;
  /** Dateien unter root (relativ zu src/), ohne Ordner fremder Blöcke. */
  files: string[];
  blockJson: Record<string, unknown> | null;
}

/** Liegt path in dir (oder ist dir)? Beide relativ, mit "/". */
export const within = (path: string, dir: string): boolean => path === dir || path.startsWith(dir + "/");

/**
 * Editor-Dateien eines eigenen Blocks: alles unter root, außer Ordnern mit einer anderen
 * block.json (die gehören zu einem anderen Block, z. B. dem Kind-Block aus demselben Archiv).
 */
export function customBlockFiles(files: readonly string[], root: string, dir: string): string[] {
  const foreignBlockDirs = files
    .filter((file) => file.endsWith("/block.json") || file === "block.json")
    .map((file) => file.split("/").slice(0, -1).join("/"))
    .filter((blockDir) => blockDir !== dir && within(blockDir, root) && !within(dir, blockDir));
  return files.filter((file) => within(file, root) && !foreignBlockDirs.some((foreign) => within(file, foreign))).sort();
}

/** "slide_ids" → "slideIds" (identisch zu graphql_register_types_function in PHP). */
export const camelCase = (key: string): string => key.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());
export const pascalCase = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
export const identifier = (slug: string): string => slug.replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase());

export function normalizeField(field: ManifestField): NormalizedField {
  const metaType: MetaType =
    field.metaType ?? (field.type === "number" ? "number" : field.type === "boolean" ? "boolean" : "string");
  const attributeType = field.type === "number" ? "number" : field.type === "boolean" ? "boolean" : "string";
  return {
    ...field,
    attribute: field.attribute ?? camelCase(field.key),
    metaType,
    attributeType,
    graphqlField: camelCase(field.key),
  };
}

function listFiles(dir: string, base = ""): string[] {
  if (!existsSync(dir)) {
    return [];
  }
  const out: string[] = [];
  for (const entry of readdirSync(dir).sort()) {
    const abs = join(dir, entry);
    const rel = base ? `${base}/${entry}` : entry;
    if (statSync(abs).isDirectory()) {
      out.push(...listFiles(abs, rel));
    } else {
      out.push(rel);
    }
  }
  return out;
}

/** Unterstützte Versionen des Paket-Vertrags (specVersion). */
export const SUPPORTED_SPEC_VERSIONS = [1] as const;
/** Pfad des gemeinsamen Schemas relativ zur Repo-Wurzel (Generator, Builder, Validator). */
export const SCHEMA_PATH = "schemas/component-manifest.schema.json";

/**
 * specVersion vor der Schemaprüfung lesen: Unbekannte Versionen bekommen eine klare Meldung
 * statt eines Schemafehlers. manifestVersion gilt als veralteter Alias.
 * @returns Fehlermeldung oder null
 */
export function specVersionProblem(manifest: unknown): string | null {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) return "Manifest ist kein JSON-Objekt.";
  const m = manifest as Record<string, unknown>;
  const version = m.specVersion ?? m.manifestVersion;
  if (version === undefined) return `specVersion fehlt (unterstützt: ${SUPPORTED_SPEC_VERSIONS.join(", ")}).`;
  if (m.specVersion !== undefined && m.manifestVersion !== undefined && m.specVersion !== m.manifestVersion) {
    return "specVersion und das veraltete manifestVersion widersprechen sich; nur specVersion angeben.";
  }
  if (!(SUPPORTED_SPEC_VERSIONS as readonly unknown[]).includes(version)) {
    return `specVersion ${JSON.stringify(version)} wird nicht unterstützt (unterstützt: ${SUPPORTED_SPEC_VERSIONS.join(", ")}). Paket für eine unterstützte Version des Vertrags bauen.`;
  }
  return null;
}

/** Schema-Validator (gemeinsames Schema, einmal kompiliert je Wurzel). */
export type ManifestValidate = ((data: unknown) => boolean) & { errors?: Array<{ instancePath: string; message?: string; params?: Record<string, unknown> }> | null };
const validators = new Map<string, ManifestValidate>();
export function manifestValidator(repoRoot: string): ManifestValidate {
  let validate = validators.get(repoRoot);
  if (!validate) {
    const schema = JSON.parse(readFileSync(join(repoRoot, SCHEMA_PATH), "utf8"));
    validate = new Ajv2020({ allErrors: true, strict: false }).compile(schema);
    validators.set(repoRoot, validate);
  }
  return validate;
}

export class ManifestError extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    super("Ungültige Manifeste:\n  - " + problems.join("\n  - "));
    this.problems = problems;
  }
}

export interface LegacyInventory {
  cptSlugs: Set<string>;
  blockNames: Set<string>;
  factoryKeys: Set<string>;
}

/** Sanitizing wie register_new_CPT() in PHP. */
export const legacyCptSlug = (displayName: string): string =>
  displayName.replace(/[^a-zA-Z0-9 ]/g, "").replace(/ /g, "_").toLowerCase().slice(0, 20);

/** Bestandskomponenten, die (noch) nicht über Manifeste laufen – für Kollisionsprüfungen. */
export function readLegacyInventory(repoRoot: string): LegacyInventory {
  const inventory: LegacyInventory = { cptSlugs: new Set(), blockNames: new Set(), factoryKeys: new Set() };
  const dict = join(repoRoot, "nextpress_gb_element_plugin/CPTs/cpt_dictionary.php");
  if (existsSync(dict)) {
    for (const m of readFileSync(dict, "utf8").matchAll(/'([^']+)'\s*=>\s*\[/g)) {
      inventory.cptSlugs.add(legacyCptSlug(m[1]));
    }
  }
  const src = join(repoRoot, "nextpress_gb_element_plugin/src");
  if (existsSync(src)) {
    for (const dir of readdirSync(src)) {
      const blockJson = join(src, dir, "block.json");
      if (dir !== "generated" && existsSync(blockJson)) {
        inventory.blockNames.add(JSON.parse(readFileSync(blockJson, "utf8")).name);
      }
    }
  }
  const factory = join(repoRoot, "wp-next-app/src/utils/ComponentFactoryMap.tsx");
  if (existsSync(factory)) {
    for (const m of readFileSync(factory, "utf8").matchAll(/^\s{4}"([^"]+)":\s*async/gm)) {
      inventory.factoryKeys.add(m[1]);
    }
  }
  // Kontaktformular-CPTs/-Blöcke
  for (const slug of ["np_contact_form", "form_block", "textbox", "textarea", "select", "checkbox", "radio_group", "date_picker", "switch", "file_upload"]) {
    inventory.cptSlugs.add(slug);
  }
  return inventory;
}

const RESERVED_TOKENS = new Set(["NpContactForm", "NpFormBlock"]);
const WP_RESERVED_POST_TYPES = new Set([
  "post", "page", "attachment", "revision", "nav_menu_item", "custom_css", "customize_changeset",
  "oembed_cache", "user_request", "wp_block", "wp_template", "wp_template_part", "wp_global_styles",
  "wp_navigation", "wp_font_family", "wp_font_face", "action", "author", "order", "theme",
]);

/**
 * Lädt alle Manifeste unter components/ und prüft Schema + Querbezüge.
 * Wirft ManifestError mit allen Problemen.
 */
export function loadManifests(repoRoot: string, componentsDir = join(repoRoot, "components")): LoadedManifest[] {
  const validate = manifestValidator(repoRoot);
  const problems: string[] = [];
  const loaded: LoadedManifest[] = [];

  const dirs = existsSync(componentsDir) ? readdirSync(componentsDir).sort() : [];
  for (const dirName of dirs) {
    const dir = join(componentsDir, dirName);
    const file = join(dir, "component.manifest.json");
    if (!statSync(dir).isDirectory() || !existsSync(file)) {
      continue;
    }
    let manifest: Manifest;
    try {
      manifest = JSON.parse(readFileSync(file, "utf8"));
    } catch (e) {
      problems.push(`${dirName}: JSON nicht lesbar (${(e as Error).message})`);
      continue;
    }
    const versionProblem = specVersionProblem(manifest);
    if (versionProblem) {
      problems.push(`${dirName}: ${versionProblem}`);
      continue;
    }
    if ((manifest as unknown as Record<string, unknown>).editorFor !== undefined) {
      problems.push(`${dirName}: editorFor gehört nur in Upload-Pakete (Variante B); im Repo steht das zusammengeführte Manifest.`);
      continue;
    }
    if (!validate(manifest)) {
      for (const err of validate.errors ?? []) {
        problems.push(`${dirName}${err.instancePath || ""}: ${err.message}`);
      }
      continue;
    }
    if (manifest.slug !== dirName) {
      problems.push(`${dirName}: slug "${manifest.slug}" muss dem Ordnernamen entsprechen`);
    }
    const allFiles = listFiles(join(dir, "src"));
    let customBlock: CustomBlock | undefined;
    if (manifest.block) {
      const { root, dir: blockDir } = manifest.block;
      let blockJson: Record<string, unknown> | null = null;
      const blockJsonPath = join(dir, "src", blockDir, "block.json");
      if (existsSync(blockJsonPath)) {
        try {
          blockJson = JSON.parse(readFileSync(blockJsonPath, "utf8"));
        } catch (e) {
          problems.push(`${dirName}: src/${blockDir}/block.json nicht lesbar (${(e as Error).message})`);
        }
      }
      customBlock = { root, dir: blockDir, files: customBlockFiles(allFiles, root, blockDir), blockJson };
    }
    loaded.push({
      manifest,
      dir,
      srcFiles: manifest.block ? allFiles.filter((file) => !within(file, manifest.block!.root)) : allFiles,
      fields: manifest.fields.map(normalizeField),
      ...(customBlock && { customBlock }),
    });
  }

  problems.push(...crossValidate(loaded, readLegacyInventory(repoRoot)));
  if (problems.length) {
    throw new ManifestError(problems);
  }
  return loaded;
}

export function crossValidate(loaded: LoadedManifest[], legacy: LegacyInventory): string[] {
  const problems: string[] = [];
  const byBlock = new Map(loaded.map((l) => [l.manifest.blockName, l]));

  const unique = (label: string, values: Array<[string, string]>) => {
    const seen = new Map<string, string>();
    for (const [owner, value] of values) {
      if (seen.has(value)) {
        problems.push(`${owner}: ${label} "${value}" ist bereits von ${seen.get(value)} belegt`);
      }
      seen.set(value, owner);
    }
  };
  unique("blockName", loaded.map((l) => [l.manifest.slug, l.manifest.blockName]));
  unique("cpt.slug", loaded.map((l) => [l.manifest.slug, l.manifest.cpt.slug]));
  unique("cpt.graphqlSingleName", loaded.map((l) => [l.manifest.slug, l.manifest.cpt.graphqlSingleName]));
  unique("token.name", loaded.map((l) => [l.manifest.slug, l.manifest.token.name]));

  for (const { manifest: m, fields, srcFiles, customBlock } of loaded) {
    const at = m.slug;
    if (customBlock) problems.push(...validateCustomBlock(m, fields, customBlock));
    if (legacy.cptSlugs.has(m.cpt.slug)) {
      problems.push(`${at}: CPT "${m.cpt.slug}" existiert bereits in cpt_dictionary.php`);
    }
    if (WP_RESERVED_POST_TYPES.has(m.cpt.slug)) {
      problems.push(`${at}: CPT "${m.cpt.slug}" ist ein reservierter WordPress-Name`);
    }
    if (legacy.blockNames.has(m.blockName)) {
      problems.push(`${at}: Block "${m.blockName}" existiert bereits als handgeschriebener Block`);
    }
    if (legacy.factoryKeys.has(m.token.name) || RESERVED_TOKENS.has(m.token.name)) {
      problems.push(`${at}: Token "${m.token.name}" ist bereits in ComponentFactoryMap belegt`);
    }

    const metaKeys = new Set<string>(["attributes"]);
    const attrs = new Set<string>(["cptId", "instanceId"]);
    for (const f of fields) {
      if (metaKeys.has(f.key)) problems.push(`${at}: Meta-Key "${f.key}" doppelt`);
      if (attrs.has(f.attribute)) problems.push(`${at}: Attribut "${f.attribute}" doppelt`);
      metaKeys.add(f.key);
      attrs.add(f.attribute);
      if (f.type === "enum" && !f.options?.length) problems.push(`${at}: Feld "${f.key}" (enum) braucht options`);
      if (f.default !== undefined && f.type === "enum" && !f.options?.some((o) => o.value === f.default)) {
        problems.push(`${at}: Default von "${f.key}" ist keine erlaubte Option`);
      }
    }
    for (const key of [m.children?.idsMetaKey, m.innerContent?.contentMetaKey, m.innerContent?.idsMetaKey, ...Object.keys(m.block?.extraMeta ?? {})]) {
      if (key && metaKeys.has(key)) problems.push(`${at}: Meta-Key "${key}" doppelt`);
      if (key) metaKeys.add(key);
    }
    if (m.children?.idsAttribute && attrs.has(m.children.idsAttribute)) {
      problems.push(`${at}: Attribut "${m.children.idsAttribute}" doppelt`);
    }
    if (m.children && m.innerContent) {
      problems.push(`${at}: children und innerContent schließen sich aus`);
    }
    if (m.token.style === "wrapped" && !m.innerContent) {
      problems.push(`${at}: token.style "wrapped" erfordert innerContent`);
    }
    if (m.children) {
      const child = byBlock.get(m.children.block);
      if (!child) {
        problems.push(`${at}: Kind-Block "${m.children.block}" hat kein Manifest`);
      } else if (child.manifest.parent !== m.blockName) {
        problems.push(`${at}: Kind "${child.manifest.slug}" muss parent "${m.blockName}" deklarieren`);
      }
    }
    if (m.parent) {
      const parent = byBlock.get(m.parent);
      if (!parent || parent.manifest.children?.block !== m.blockName) {
        problems.push(`${at}: parent "${m.parent}" führt diesen Block nicht als children.block`);
      }
    }
    if (m.editor?.labelField && !fields.some((f) => f.attribute === m.editor?.labelField)) {
      problems.push(`${at}: editor.labelField "${m.editor.labelField}" ist kein Feld-Attribut`);
    }

    const r = m.render;
    if (r.factory && !r.mapper && !r.component) {
      problems.push(`${at}: render.factory verlangt mapper oder component`);
    }
    if (r.component && !r.mapper && !r.props) {
      problems.push(`${at}: render.component ohne mapper verlangt props`);
    }
    for (const file of [r.mapper, r.component?.file]) {
      if (file && !srcFiles.includes(file)) {
        problems.push(`${at}: Datei src/${file} fehlt`);
      }
    }
    for (const [prop, source] of Object.entries(r.props ?? {})) {
      if ("field" in source && !fields.some((f) => f.key === source.field)) {
        problems.push(`${at}: render.props.${prop} verweist auf unbekanntes Feld "${source.field}"`);
      }
      if ("innerContent" in source && !m.innerContent) {
        problems.push(`${at}: render.props.${prop} nutzt innerContent, das Manifest hat keins`);
      }
      if ("children" in source) {
        const child = m.children ? byBlock.get(m.children.block) : undefined;
        if (!child) {
          problems.push(`${at}: render.props.${prop} nutzt children, das Manifest hat keine`);
        } else {
          for (const [cp, cs] of Object.entries(source.children.map ?? {})) {
            if ("field" in cs && !child.fields.some((f) => f.key === cs.field)) {
              problems.push(`${at}: render.props.${prop}.${cp} verweist auf unbekanntes Kind-Feld "${cs.field}"`);
            }
          }
        }
      }
    }
  }
  return problems;
}

/**
 * Eigener Block: block.json muss zum Manifest passen, sonst registriert WordPress einen anderen
 * Block, als die Registry (Abilities, CPT, Next) erwartet.
 */
function validateCustomBlock(m: Manifest, fields: NormalizedField[], block: CustomBlock): string[] {
  const at = m.slug;
  const problems: string[] = [];
  if (!within(block.dir, block.root)) problems.push(`${at}: block.dir "${block.dir}" liegt nicht in block.root "${block.root}"`);
  if (m.innerContent) problems.push(`${at}: eigener Block-Code und innerContent werden nicht zusammen unterstützt`);
  const json = block.blockJson;
  if (!json) {
    problems.push(`${at}: src/${block.dir}/block.json fehlt`);
    return problems;
  }
  if (!block.files.includes(`${block.dir}/index.js`)) problems.push(`${at}: src/${block.dir}/index.js fehlt (Einstieg des Editor-Skripts)`);
  if (json.name !== m.blockName) problems.push(`${at}: block.json "name" ist "${String(json.name)}", erwartet "${m.blockName}"`);
  if (json.editorScript !== "file:./index.js") problems.push(`${at}: block.json "editorScript" muss "file:./index.js" sein`);
  for (const key of ["render", "viewScript", "viewScriptModule", "script", "scriptModule"]) {
    if (key in json) problems.push(`${at}: block.json "${key}" ist nicht erlaubt (Next.js rendert das Frontend, PHP wird nie geladen)`);
  }
  const parent = Array.isArray(json.parent) ? (json.parent as unknown[]) : [];
  if (m.parent && !parent.includes(m.parent)) problems.push(`${at}: block.json "parent" muss "${m.parent}" enthalten`);
  if (!m.parent && parent.length) problems.push(`${at}: block.json hat "parent", das Manifest nicht`);
  const attributes = json.attributes && typeof json.attributes === "object" ? (json.attributes as Record<string, unknown>) : {};
  for (const required of ["cptId", "instanceId"]) {
    if (!(required in attributes)) problems.push(`${at}: block.json braucht das Attribut "${required}"`);
  }
  for (const f of fields) {
    if (!(f.attribute in attributes)) problems.push(`${at}: Feld "${f.key}" nutzt das Attribut "${f.attribute}", das block.json nicht hat (Feld "attribute" setzen)`);
  }
  if (m.children?.idsAttribute && !(m.children.idsAttribute in attributes)) {
    problems.push(`${at}: children.idsAttribute "${m.children.idsAttribute}" fehlt in block.json`);
  }
  return problems;
}
