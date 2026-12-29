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
 * Eigener Gutenberg-Block-Code in einem Upload (manifest.block, nur Administratoren).
 *
 * Erkennung: jeder Ordner mit block.json ist ein Block; sein Editor-Code ist alles, was von
 * <dir>/index.js aus relativ importiert wird (JS, SCSS/CSS, Bilder, JSON). Der vorgeschlagene
 * root ist der gemeinsame Ordner dieser Dateien.
 *
 * Prüfung: Importe bleiben im Editor-Ordner (sonst bündelt webpack fremde Dateien ins öffentliche
 * Volume), npm-Pakete nur aus dem Block-Plugin, keine Node-Module, kein dynamisches require/import().
 * Dazu kommen die Sicherheitsregeln aus editor-rules.ts: Der Code läuft im WP-Admin im Browser
 * aller Redakteure. Gemeinsame Helfer (useCptSync …) kommen aus dem Alias @nextpress/editor.
 */

import ts from "typescript";
import { packageName } from "./analyze.ts";
import { checkEditorScript, checkEditorStyle } from "./editor-rules.ts";
import type { NormalizedFile } from "./sources.ts";
import { text } from "./sources.ts";

export interface EditorViolation {
  file: string;
  line: number;
  rule: string;
  message: string;
}

export interface EditorBlock {
  /** Ordner mit block.json (relativ zur Quelle). */
  dir: string;
  /** Vorschlag für manifest.block.root (gemeinsamer Ordner des Editor-Codes). */
  root: string;
  name: string | null;
  title: string | null;
  parent: string[];
  attributes: string[];
  /** CPT-Slugs, die der Code als Literal nennt (postType/cptName, saveEntityRecord). */
  cptSlugs: string[];
  /** Schlüssel aus meta: { … }-Objekten des Codes (was der Block in den CPT schreibt). */
  metaKeys: string[];
  /** Token aus save.js ([$Name:…]). */
  tokens: string[];
  files: string[];
}

const SCRIPT = /\.(jsx?|tsx?|mjs)$/i;
const STYLE = /\.(s?css)$/i;
const ASSET = /\.(s?css|svg|png|jpe?g|webp|gif|woff2|json)$/i;
const NODE_BUILTINS = new Set([
  "assert", "async_hooks", "buffer", "child_process", "cluster", "crypto", "dgram", "dns", "fs", "http", "http2", "https",
  "inspector", "module", "net", "os", "path", "perf_hooks", "process", "readline", "repl", "stream", "tls", "tty", "url",
  "util", "v8", "vm", "worker_threads", "zlib",
]);

export const within = (path: string, dir: string): boolean => dir === "" || path === dir || path.startsWith(dir + "/");

/** Relativen Pfad auflösen; null, wenn er die Quelle verlässt. */
export function joinRelative(from: string, specifier: string): string | null {
  const base = from.split("/").slice(0, -1);
  for (const part of specifier.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (!base.length) return null;
      base.pop();
    } else base.push(part);
  }
  return base.join("/");
}

function resolveScript(from: string, specifier: string, paths: ReadonlySet<string>): string | null {
  const target = joinRelative(from, specifier);
  if (target === null) return null;
  const candidates = [target, ...[".js", ".jsx", ".ts", ".tsx", ".mjs", ".json"].flatMap((ext) => [target + ext, `${target}/index${ext}`])];
  return candidates.find((candidate) => paths.has(candidate)) ?? null;
}

/** Sass-Auflösung: Datei, _Partial, mit/ohne Endung, index. */
function resolveStyle(from: string, specifier: string, paths: ReadonlySet<string>): string | null {
  const target = joinRelative(from, specifier);
  if (target === null) return null;
  const dir = target.split("/").slice(0, -1).join("/");
  const name = target.split("/").pop()!;
  const prefix = dir ? `${dir}/` : "";
  const candidates = [target, `${prefix}_${name}`];
  for (const ext of [".scss", ".css"]) candidates.push(target + ext, `${prefix}_${name}${ext}`, `${target}/index${ext}`, `${target}/_index${ext}`);
  return candidates.find((candidate) => paths.has(candidate)) ?? null;
}

function commonDir(paths: string[]): string {
  const split = paths.map((p) => p.split("/").slice(0, -1));
  const first = split[0] ?? [];
  let length = first.length;
  for (const parts of split) {
    let i = 0;
    while (i < length && parts[i] === first[i]) i++;
    length = i;
  }
  return first.slice(0, length).join("/");
}

interface ScriptFacts {
  imports: Array<{ specifier: string; line: number; names?: string[] }>;
  cptSlugs: string[];
  metaKeys: string[];
  violations: EditorViolation[];
}

const CPT_NAMES = /^(cptName|cptSlug|postType|post_type|cptType)$/;

function scanScript(file: NormalizedFile): ScriptFacts {
  const source = ts.createSourceFile(file.path, text(file), ts.ScriptTarget.Latest, true, /\.tsx?$/.test(file.path) ? ts.ScriptKind.TSX : ts.ScriptKind.JSX);
  const facts: ScriptFacts = { imports: [], cptSlugs: [], metaKeys: [], violations: [] };
  const lineOf = (node: ts.Node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
  const nameOf = (name: ts.PropertyName | ts.BindingName): string | null =>
    ts.isIdentifier(name) || ts.isStringLiteral(name) ? name.text : null;

  const visit = (node: ts.Node): void => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      const names: string[] = [];
      if (ts.isImportDeclaration(node) && node.importClause) {
        if (node.importClause.name) names.push("default");
        const bindings = node.importClause.namedBindings;
        if (bindings && ts.isNamespaceImport(bindings)) names.push("*");
        if (bindings && ts.isNamedImports(bindings)) names.push(...bindings.elements.map((e) => (e.propertyName ?? e.name).text));
      }
      facts.imports.push({ specifier: node.moduleSpecifier.text, line: lineOf(node), names });
    } else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === "require"))) {
      const arg = node.arguments[0];
      // Variable Pfade meldet checkEditorScript (editor-dynamic-import).
      if (arg && (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg))) facts.imports.push({ specifier: arg.text, line: lineOf(node) });
    }

    // Was schreibt der Block in den CPT?
    if ((ts.isPropertyAssignment(node) || ts.isVariableDeclaration(node)) && node.initializer) {
      const name = nameOf(node.name);
      const init = node.initializer;
      if (name && CPT_NAMES.test(name) && ts.isStringLiteral(init)) facts.cptSlugs.push(init.text);
      if (name === "meta" && ts.isObjectLiteralExpression(init)) {
        for (const property of init.properties) {
          const key = property.name ? nameOf(property.name as ts.PropertyName) : null;
          if (key) facts.metaKeys.push(key);
        }
      }
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "saveEntityRecord") {
      const type = node.arguments[1];
      if (type && ts.isStringLiteral(type)) facts.cptSlugs.push(type.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  for (const hit of checkEditorScript(source)) facts.violations.push({ file: file.path, ...hit });
  return facts;
}

/** @import/@use/@forward und url(…) aus SCSS/CSS (Kommentare entfernt). */
function styleReferences(content: string): Array<{ kind: "import" | "url"; target: string; line: number }> {
  const stripped = content.replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, " ")).replace(/(^|[^:])\/\/[^\n]*/g, "$1");
  const out: Array<{ kind: "import" | "url"; target: string; line: number }> = [];
  const lineAt = (index: number) => stripped.slice(0, index).split("\n").length;
  for (const match of stripped.matchAll(/@(?:import|use|forward)\s+([^;]+);/g)) {
    for (const quoted of match[1]!.matchAll(/["']([^"']+)["']/g)) out.push({ kind: "import", target: quoted[1]!, line: lineAt(match.index!) });
  }
  for (const match of stripped.matchAll(/url\(\s*(["']?)([^"')]+)\1\s*\)/g)) out.push({ kind: "url", target: match[2]!.trim(), line: lineAt(match.index!) });
  return out;
}

/** Alias der gemeinsamen Editor-Helfer (nextpress_gb_element_plugin/src/editor-runtime) und seine Exporte. */
export const EDITOR_RUNTIME = "@nextpress/editor";
export const EDITOR_RUNTIME_EXPORTS = ["useCptSync", "childCptIds"] as const;

export interface EditorPolicy {
  /** npm-Pakete, die der Editor-Code importieren darf (aus dem Block-Plugin). */
  packages: readonly string[];
}

function packageAllowed(specifier: string, policy: EditorPolicy): boolean {
  const name = packageName(specifier);
  return name.startsWith("@wordpress/") || ["react", "react-dom"].includes(name) || policy.packages.includes(name);
}

interface Closure {
  files: Set<string>;
  violations: EditorViolation[];
  cptSlugs: Set<string>;
  metaKeys: Set<string>;
}

/** Editor-Code ab einem Einstieg einsammeln und prüfen. root=null: nur Grenze "Quelle" (Erkennung). */
function collect(entry: string, root: string | null, byPath: ReadonlyMap<string, NormalizedFile>, policy: EditorPolicy): Closure {
  const paths = new Set(byPath.keys());
  const closure: Closure = { files: new Set(), violations: [], cptSlugs: new Set(), metaKeys: new Set() };
  const queue = [entry];
  const add = (file: string, line: number, rule: string, message: string) => closure.violations.push({ file, line, rule, message });
  while (queue.length) {
    const path = queue.shift()!;
    if (closure.files.has(path)) continue;
    closure.files.add(path);
    const file = byPath.get(path);
    if (!file) continue;
    const reach = (target: string | null, specifier: string, line: number) => {
      if (target === null) return add(path, line, "editor-import-missing", `Import "${specifier}" zeigt auf keine mitgelieferte Datei.`);
      if (root !== null && !within(target, root)) return add(path, line, "editor-outside-root", `Import "${specifier}" verlässt den Editor-Ordner "${root}".`);
      queue.push(target);
    };
    if (SCRIPT.test(path)) {
      const facts = scanScript(file);
      closure.violations.push(...facts.violations);
      facts.cptSlugs.forEach((slug) => closure.cptSlugs.add(slug));
      facts.metaKeys.forEach((key) => closure.metaKeys.add(key));
      for (const { specifier, line, names } of facts.imports) {
        if (specifier === EDITOR_RUNTIME) {
          const unknown = (names ?? []).filter((name) => !(EDITOR_RUNTIME_EXPORTS as readonly string[]).includes(name));
          if (unknown.length) add(path, line, "editor-runtime-export", `${EDITOR_RUNTIME} exportiert ${unknown.map((n) => `"${n}"`).join(", ")} nicht (verfügbar: ${EDITOR_RUNTIME_EXPORTS.join(", ")}; nur benannte Importe).`);
          continue;
        }
        if (specifier.startsWith(".")) {
          reach(ASSET.test(specifier) ? (paths.has(joinRelative(path, specifier) ?? "") ? joinRelative(path, specifier) : null) : resolveScript(path, specifier, paths), specifier, line);
        } else if (specifier.startsWith("/") || /^[a-z]+:/i.test(specifier)) {
          add(path, line, "editor-absolute", `Absoluter Import "${specifier}" ist nicht erlaubt.`);
        } else if (NODE_BUILTINS.has(packageName(specifier.replace(/^node:/, "")))) {
          add(path, line, "editor-node", `Node-Modul "${specifier}" gibt es im Editor nicht.`);
        } else if (!packageAllowed(specifier, policy)) {
          add(path, line, "editor-package", `Paket "${specifier}" ist im Block-Plugin nicht installiert (erlaubt: @wordpress/*, react, ${policy.packages.join(", ")}).`);
        }
      }
    } else if (STYLE.test(path)) {
      for (const hit of checkEditorStyle(text(file))) closure.violations.push({ file: path, ...hit });
      for (const ref of styleReferences(text(file))) {
        const target = ref.target;
        if (ref.kind === "import") {
          if (target.startsWith("sass:") || /^https?:\/\//.test(target)) continue;
          if (target.startsWith("/") || /^[a-z]+:/i.test(target)) {
            add(path, ref.line, "editor-absolute", `Absoluter Import "${target}" ist nicht erlaubt.`);
          } else if (target.startsWith("~") || target.startsWith("@")) {
            const name = target.replace(/^~/, "");
            if (!packageAllowed(name, policy)) add(path, ref.line, "editor-package", `Paket "${name}" ist im Block-Plugin nicht installiert.`);
          } else {
            reach(resolveStyle(path, target, paths), target, ref.line);
          }
        } else {
          if (/^(data:|https?:\/\/|#)/i.test(target)) continue;
          if (target.startsWith("/") || /^[a-z]+:/i.test(target)) {
            add(path, ref.line, "editor-absolute", `url(${target}) mit absolutem Pfad ist nicht erlaubt.`);
          } else {
            const clean = target.split(/[?#]/)[0]!;
            const resolved = joinRelative(path, clean);
            reach(resolved !== null && paths.has(resolved) ? resolved : null, target, ref.line);
          }
        }
      }
    }
  }
  return closure;
}

function readJson(file: NormalizedFile | undefined): Record<string, unknown> | null {
  if (!file) return null;
  try {
    const data = JSON.parse(text(file));
    return data && typeof data === "object" ? data : null;
  } catch {
    return null;
  }
}

/** Alle Blöcke einer Quelle erkennen (Ordner mit block.json). */
export function detectEditorBlocks(files: readonly NormalizedFile[], policy: EditorPolicy, roots?: ReadonlyMap<string, string>): { blocks: EditorBlock[]; violations: EditorViolation[] } {
  const byPath = new Map(files.map((file) => [file.path, file]));
  const blocks: EditorBlock[] = [];
  const violations: EditorViolation[] = [];
  for (const file of files.filter((f) => f.path === "block.json" || f.path.endsWith("/block.json")).sort((a, b) => a.path.localeCompare(b.path))) {
    const dir = file.path.split("/").slice(0, -1).join("/");
    const json = readJson(file);
    if (!json) {
      violations.push({ file: file.path, line: 0, rule: "editor-block-json", message: "block.json ist kein gültiges JSON." });
      continue;
    }
    const entry = dir ? `${dir}/index.js` : "index.js";
    if (!byPath.has(entry)) {
      violations.push({ file: file.path, line: 0, rule: "editor-entry", message: `${entry} fehlt (Einstieg des Editor-Skripts, block.json "editorScript": "file:./index.js").` });
      continue;
    }
    const fixedRoot = roots?.get(dir) ?? null;
    const closure = collect(entry, fixedRoot, byPath, policy);
    closure.files.add(file.path);
    const blockFiles = [...closure.files].filter((path) => byPath.has(path)).sort();
    const root = fixedRoot ?? commonDir(blockFiles);
    if (!root) violations.push({ file: file.path, line: 0, rule: "editor-root", message: "Der Editor-Code muss in einem eigenen Ordner liegen (z. B. GutenbergBlock/<block>/), nicht auf oberster Ebene." });
    violations.push(...closure.violations);
    const save = byPath.get(dir ? `${dir}/save.js` : "save.js");
    const tokens = save ? [...new Set([...text(save).matchAll(/\[\$([A-Za-z][A-Za-z0-9]*):/g)].map((m) => m[1]!))] : [];
    blocks.push({
      dir,
      root,
      name: typeof json.name === "string" ? json.name : null,
      title: typeof json.title === "string" ? json.title : null,
      parent: Array.isArray(json.parent) ? json.parent.filter((p): p is string => typeof p === "string") : [],
      attributes: json.attributes && typeof json.attributes === "object" ? Object.keys(json.attributes) : [],
      cptSlugs: [...closure.cptSlugs].sort(),
      metaKeys: [...closure.metaKeys].sort(),
      tokens,
      files: blockFiles,
    });
  }
  return { blocks, violations };
}

/** Dateien, die zum Editor-Code gehören (alle Block-Roots). */
export function editorFileSet(files: readonly NormalizedFile[], blocks: readonly EditorBlock[]): Set<string> {
  const set = new Set<string>();
  for (const file of files) {
    if (blocks.some((block) => block.root && within(file.path, block.root))) set.add(file.path);
    if (blocks.some((block) => block.files.includes(file.path))) set.add(file.path);
  }
  return set;
}
