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
 * Statische Analyse von Komponenten-Code (ARCHITECTURE.md §7.2) mit der TypeScript-Compiler-API:
 *  - Importe: relativ innerhalb der Quelle, lokale Aliase, npm-Pakete nur aus der Allowlist
 *  - verbotene APIs (process, require, eval, fetch, dynamisches import(), "use server", …)
 *  - Einstiegskomponente und ihre Props (Vorlage für den Manifest-Vorschlag)
 * Die Prüfung ist eine Hürde, keine Sandbox. Der Code läuft danach im Next-Prozess.
 */

import ts from "typescript";
import { CODE_EXT, type NormalizedFile, text } from "./sources.ts";
import { detectEditorBlocks, editorFileSet, type EditorBlock } from "./editor.ts";

export interface Allowlist {
  packages: string[];
  localPrefixes: string[];
  /** npm-Pakete für eigenen Gutenberg-Code (dependencies des Block-Plugins). */
  editorPackages?: string[];
}

export interface Violation {
  file: string;
  line: number;
  rule: string;
  message: string;
}

export interface PropInfo {
  name: string;
  type: string;
  optional: boolean;
  default?: unknown;
  doc?: string;
  /** Vorschlag für das Manifest-Feld; null = nicht als Feld abbildbar (Default im Code bleibt). */
  field: { type: string; options?: string[] } | null;
}

export interface ComponentCandidate {
  file: string;
  export: string;
  name: string;
  props: PropInfo[];
  usesClientFeatures: boolean;
  hasUseClient: boolean;
}

export interface AnalysisResult {
  ok: boolean;
  violations: Violation[];
  imports: { packages: string[]; local: string[] };
  entry: ComponentCandidate | null;
  candidates: ComponentCandidate[];
  notes: string[];
  /** Eigener Gutenberg-Code (Ordner mit block.json); wird nicht nach den Next-Regeln geprüft. */
  editorBlocks: EditorBlock[];
}

const FORBIDDEN_IDENTIFIERS: Record<string, string> = {
  process: "Zugriff auf process/Umgebungsvariablen ist nicht erlaubt.",
  require: "require() ist nicht erlaubt, bitte statische import-Anweisungen verwenden.",
  eval: "eval() ist nicht erlaubt.",
  Function: "new Function()/Function() ist nicht erlaubt.",
  fetch: "Netzwerkzugriffe (fetch) sind in Komponenten nicht erlaubt; Daten kommen über die Block-Felder.",
  XMLHttpRequest: "Netzwerkzugriffe (XMLHttpRequest) sind nicht erlaubt.",
  WebSocket: "Netzwerkzugriffe (WebSocket) sind nicht erlaubt.",
  EventSource: "Netzwerkzugriffe (EventSource) sind nicht erlaubt.",
  sendBeacon: "Netzwerkzugriffe (sendBeacon) sind nicht erlaubt.",
  importScripts: "importScripts ist nicht erlaubt.",
  Worker: "Web Worker sind nicht erlaubt.",
  SharedWorker: "Web Worker sind nicht erlaubt.",
  __non_webpack_require__: "Direkter Modulzugriff ist nicht erlaubt.",
  dangerouslySetInnerHTML: "dangerouslySetInnerHTML ist nicht erlaubt (XSS); Text über Props übergeben.",
  Deno: "Laufzeit-APIs sind nicht erlaubt.",
  Bun: "Laufzeit-APIs sind nicht erlaubt.",
};
/** Regelkatalog für Next-Code (Spezifikation, Tabelle wird daraus erzeugt). */
export const NEXT_RULES: ReadonlyArray<{ id: string; forbids: string; reason: string }> = [
  ...Object.entries(FORBIDDEN_IDENTIFIERS)
    .filter(([name]) => name !== "dangerouslySetInnerHTML")
    .map(([name, message]) => ({ id: `forbidden-${name}`, forbids: name, reason: message })),
  { id: "dangerous-html", forbids: "dangerouslySetInnerHTML", reason: "HTML aus Daten würde ungefiltert ausgeführt (XSS)" },
  { id: "dynamic-import", forbids: "import()", reason: "lädt Code nach, der beim Bauen nicht geprüft wurde" },
  { id: "require", forbids: "import x = require()", reason: "nur statische ES-Importe werden geprüft" },
  { id: "global-index", forbids: "window[…], globalThis[…], self[…], global[…], document[…] mit berechnetem Schlüssel", reason: "umgeht die Prüfung der Namen" },
  { id: "use-server", forbids: '"use server" (Server Actions)', reason: "Komponenten laufen ohne Server-Logik; Daten kommen über Block-Felder" },
  { id: "cookie", forbids: "document.cookie", reason: "Sitzungsdaten gehören nicht in Komponenten" },
  { id: "import", forbids: "Node-Module, nicht freigegebene npm-Pakete, interne Pfade außer den freigegebenen Aliasen", reason: "nur geprüfter, installierter Code wird gebündelt" },
  { id: "import-missing", forbids: "relative Importe ohne Datei im Paket", reason: "alles, was zur Komponente gehört, liegt im Paket" },
  { id: "scss-next", forbids: "SCSS in Next-Code", reason: "Next.js baut ohne Sass; SCSS nur im Editor-Code" },
];

const GLOBAL_OBJECTS = new Set(["globalThis", "window", "self", "global", "document"]);
const NODE_BUILTINS = new Set([
  "assert", "async_hooks", "buffer", "child_process", "cluster", "console", "constants", "crypto", "dgram", "diagnostics_channel",
  "dns", "domain", "events", "fs", "http", "http2", "https", "inspector", "module", "net", "os", "path", "perf_hooks", "process",
  "punycode", "querystring", "readline", "repl", "stream", "string_decoder", "sys", "timers", "tls", "trace_events", "tty", "url",
  "util", "v8", "vm", "wasi", "worker_threads", "zlib",
]);
const HOOK = /^use[A-Z]/;

/** Paketname eines Bare-Imports ("@scope/pkg/sub" → "@scope/pkg"). */
export function packageName(specifier: string): string {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]!;
}

export function checkImport(specifier: string, allow: Allowlist): string | null {
  if (specifier.startsWith(".")) return null; // relativ: separat aufgelöst
  if (specifier.startsWith("node:") || NODE_BUILTINS.has(packageName(specifier))) {
    return `Node-Modul "${specifier}" ist nicht erlaubt.`;
  }
  if (specifier.startsWith("@/")) {
    return allow.localPrefixes.some((prefix) => specifier === prefix || (prefix.endsWith("/") && specifier.startsWith(prefix)))
      ? null
      : `Interner Import "${specifier}" ist nicht erlaubt (erlaubt: ${allow.localPrefixes.join(", ")}).`;
  }
  if (allow.packages.includes(specifier) || allow.packages.includes(packageName(specifier))) return null;
  return `Paket "${specifier}" ist nicht freigegeben. Ein Vibe-Coder-Admin kann es unter Vibe-Coder → Komponenten freigeben. Bisher erlaubt: ${allow.packages.join(", ")}.`;
}

function scriptKind(path: string): ts.ScriptKind {
  if (path.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (path.endsWith(".jsx")) return ts.ScriptKind.JSX;
  if (path.endsWith(".js")) return ts.ScriptKind.JSX; // .js darf JSX enthalten (Exporte aus Tools)
  return ts.ScriptKind.TS;
}

/** Auflösung relativer Importe innerhalb der Quelle (mit Endungs- und index-Suche). */
export function resolveRelative(from: string, specifier: string, paths: ReadonlySet<string>): string | null {
  const base = from.split("/").slice(0, -1);
  for (const part of specifier.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (base.length === 0) return null;
      base.pop();
    } else base.push(part);
  }
  const target = base.join("/");
  const candidates = [target, ...[".tsx", ".ts", ".jsx", ".js"].flatMap((ext) => [target + ext, `${target}/index${ext}`])];
  return candidates.find((candidate) => paths.has(candidate)) ?? null;
}

function insideType(node: ts.Node): boolean {
  for (let current: ts.Node | undefined = node.parent; current; current = current.parent) {
    if (ts.isTypeNode(current) || ts.isInterfaceDeclaration(current) || ts.isTypeAliasDeclaration(current)) return true;
  }
  return false;
}

/** Namen, die nur als Eigenschaftsname vorkommen (obj.fetch, { fetch: … }), sind keine Zugriffe auf den globalen Wert. */
function isPropertyName(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (!parent) return false;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) {
    const owner = parent.expression;
    // window.fetch, globalThis.process, navigator.sendBeacon bleiben verboten
    return !(ts.isIdentifier(owner) && (GLOBAL_OBJECTS.has(owner.text) || owner.text === "navigator"));
  }
  if ((ts.isPropertyAssignment(parent) || ts.isPropertyDeclaration(parent) || ts.isMethodDeclaration(parent)) && parent.name === node) return true;
  if (ts.isPropertySignature(parent)) return parent.name === node;
  // const { fetch: load } = props → "fetch" ist der Schlüssel im Objekt, kein globaler Zugriff
  if (ts.isBindingElement(parent)) return parent.propertyName === node;
  return false;
}

interface FileFacts {
  imports: string[];
  defaultExport: string | null;
  namedExports: string[];
  hasUseClient: boolean;
  usesClientFeatures: boolean;
}

function scanFile(file: NormalizedFile, allow: Allowlist, paths: ReadonlySet<string>, violations: Violation[]): { source: ts.SourceFile; facts: FileFacts } {
  const source = ts.createSourceFile(file.path, text(file), ts.ScriptTarget.Latest, true, scriptKind(file.path));
  const facts: FileFacts = { imports: [], defaultExport: null, namedExports: [], hasUseClient: false, usesClientFeatures: false };
  const add = (node: ts.Node, rule: string, message: string) => {
    const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
    violations.push({ file: file.path, line: line + 1, rule, message });
  };

  for (const statement of source.statements) {
    if (!ts.isExpressionStatement(statement) || !ts.isStringLiteral(statement.expression)) break;
    if (statement.expression.text === "use client") facts.hasUseClient = true;
  }

  const checkSpecifier = (node: ts.Node, specifier: string) => {
    facts.imports.push(specifier);
    if (specifier.startsWith(".")) {
      if (/\.s[ac]ss$/i.test(specifier)) {
        add(node, "scss-next", `SCSS ("${specifier}") geht nur im Gutenberg-Block-Code; Next-Komponenten nutzen CSS oder Tailwind.`);
        return;
      }
      if (!resolveRelative(file.path, specifier, paths) && !/\.(css|svg|png|jpe?g|webp|gif|woff2|json)$/i.test(specifier)) {
        add(node, "import-missing", `Import "${specifier}" zeigt auf keine mitgelieferte Datei.`);
      } else if (/\.(css|svg|png|jpe?g|webp|gif|woff2|json)$/i.test(specifier) && !resolveAsset(file.path, specifier, paths)) {
        add(node, "import-missing", `Import "${specifier}" zeigt auf keine mitgelieferte Datei.`);
      }
      return;
    }
    const problem = checkImport(specifier, allow);
    if (problem) add(node, "import", problem);
  };

  const visit = (node: ts.Node): void => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      const typeOnly = ts.isImportDeclaration(node) ? node.importClause?.isTypeOnly : node.isTypeOnly;
      if (!typeOnly || node.moduleSpecifier.text.startsWith(".")) checkSpecifier(node, node.moduleSpecifier.text);
    } else if (ts.isImportEqualsDeclaration(node)) {
      add(node, "require", "import x = require() ist nicht erlaubt.");
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      add(node, "dynamic-import", "Dynamisches import() ist nicht erlaubt.");
    } else if (ts.isElementAccessExpression(node) && ts.isIdentifier(node.expression) && GLOBAL_OBJECTS.has(node.expression.text) && !ts.isStringLiteral(node.argumentExpression)) {
      add(node, "global-index", `Dynamischer Zugriff auf ${node.expression.text}[…] ist nicht erlaubt.`);
    } else if (ts.isExpressionStatement(node) && ts.isStringLiteral(node.expression) && node.expression.text === "use server") {
      add(node, "use-server", '"use server" (Server Actions) ist in Komponenten nicht erlaubt.');
    } else if (ts.isJsxAttribute(node) && ts.isIdentifier(node.name) && node.name.text === "dangerouslySetInnerHTML") {
      add(node, "dangerous-html", FORBIDDEN_IDENTIFIERS.dangerouslySetInnerHTML!);
    } else if (ts.isIdentifier(node) && node.text in FORBIDDEN_IDENTIFIERS && !insideType(node) && !isPropertyName(node) && !ts.isJsxAttribute(node.parent)) {
      add(node, `forbidden-${node.text}`, FORBIDDEN_IDENTIFIERS[node.text]!);
    } else if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "document" && node.name.text === "cookie") {
      add(node, "cookie", "Zugriff auf document.cookie ist nicht erlaubt.");
    }

    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && HOOK.test(node.expression.text)) facts.usesClientFeatures = true;
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && HOOK.test(node.expression.name.text)) facts.usesClientFeatures = true;
    if (ts.isJsxAttribute(node) && ts.isIdentifier(node.name) && /^on[A-Z]/.test(node.name.text)) facts.usesClientFeatures = true;

    // Exporte
    if (ts.isExportAssignment(node) && !node.isExportEquals) {
      facts.defaultExport = ts.isIdentifier(node.expression) ? node.expression.text : "default";
    }
    if ((ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) && node.name && hasExportModifier(node)) {
      if (hasDefaultModifier(node)) facts.defaultExport = node.name.text;
      else facts.namedExports.push(node.name.text);
    }
    if (ts.isVariableStatement(node) && hasExportModifier(node)) {
      for (const declaration of node.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name)) facts.namedExports.push(declaration.name.text);
      }
    }
    if (ts.isExportDeclaration(node) && !node.moduleSpecifier && node.exportClause && ts.isNamedExports(node.exportClause)) {
      for (const element of node.exportClause.elements) {
        if (element.name.text === "default") facts.defaultExport = (element.propertyName ?? element.name).text;
        else facts.namedExports.push(element.name.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { source, facts };
}

function resolveAsset(from: string, specifier: string, paths: ReadonlySet<string>): boolean {
  const base = from.split("/").slice(0, -1);
  for (const part of specifier.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (!base.length) return false;
      base.pop();
    } else base.push(part);
  }
  return paths.has(base.join("/"));
}

function hasExportModifier(node: ts.Node): boolean {
  return ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
}
function hasDefaultModifier(node: ts.Node): boolean {
  return ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some((m) => m.kind === ts.SyntaxKind.DefaultKeyword);
}

// ---------------------------------------------------------------------------
// Komponenten und Props

function findDeclaration(source: ts.SourceFile, name: string): ts.Node | null {
  let found: ts.Node | null = null;
  const visit = (node: ts.Node) => {
    if (found) return;
    if ((ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) && node.name?.text === name) found = node;
    else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name) found = node;
    else ts.forEachChild(node, visit);
  };
  ts.forEachChild(source, visit);
  return found;
}

function componentFunction(node: ts.Node | null): ts.SignatureDeclaration | null {
  if (!node) return null;
  if (ts.isFunctionDeclaration(node) || ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return node;
  if (ts.isVariableDeclaration(node) && node.initializer) {
    let init: ts.Expression = node.initializer;
    // React.memo(…), forwardRef(…)
    while (ts.isCallExpression(init) && init.arguments.length > 0) init = init.arguments[0]!;
    if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) return init;
  }
  return null;
}

function returnsJsx(fn: ts.SignatureDeclaration): boolean {
  let found = false;
  const visit = (node: ts.Node) => {
    if (found) return;
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node)) found = true;
    else ts.forEachChild(node, visit);
  };
  visit(fn);
  return found;
}

function literalValue(node: ts.Expression | undefined): unknown {
  if (!node) return undefined;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isNumericLiteral(node)) return Number(node.text);
  if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(node.operand)) return -Number(node.operand.text);
  return undefined;
}

/** TS-Typ → Feldvorschlag. Arrays, Objekte, Funktionen, ReactNode: nicht als Feld abbildbar. */
export function fieldFor(name: string, typeNode: ts.TypeNode | undefined, source: ts.SourceFile): PropInfo["field"] {
  if (!typeNode) return { type: guessStringType(name) };
  if (ts.isUnionTypeNode(typeNode)) {
    const members = typeNode.types.filter((t) => !(ts.isLiteralTypeNode(t) && t.literal.kind === ts.SyntaxKind.NullKeyword) && t.kind !== ts.SyntaxKind.UndefinedKeyword);
    if (members.length && members.every((t) => ts.isLiteralTypeNode(t) && ts.isStringLiteral(t.literal))) {
      return { type: "enum", options: members.map((t) => ((t as ts.LiteralTypeNode).literal as ts.StringLiteral).text) };
    }
    if (members.length === 1) return fieldFor(name, members[0], source);
    return null;
  }
  switch (typeNode.kind) {
    case ts.SyntaxKind.StringKeyword:
      return { type: guessStringType(name) };
    case ts.SyntaxKind.NumberKeyword:
      return { type: "number" };
    case ts.SyntaxKind.BooleanKeyword:
      return { type: "boolean" };
    default:
      return null;
  }
}

function guessStringType(name: string): string {
  if (/(image|img|photo|picture|logo|avatar|background|bg)(url|src)?$/i.test(name) || /^src$/i.test(name)) return "media";
  if (/(url|href|link)$/i.test(name)) return "url";
  if (/colou?r$/i.test(name)) return "color";
  if (/(text|description|body|content|subtitle|copy|intro|quote)$/i.test(name)) return "text";
  return "string";
}

function propsOf(fn: ts.SignatureDeclaration, source: ts.SourceFile): PropInfo[] {
  const param = fn.parameters[0];
  if (!param) return [];
  const defaults = new Map<string, unknown>();
  if (ts.isObjectBindingPattern(param.name)) {
    for (const element of param.name.elements) {
      const key = element.propertyName && ts.isIdentifier(element.propertyName) ? element.propertyName.text : ts.isIdentifier(element.name) ? element.name.text : null;
      if (key) defaults.set(key, literalValue(element.initializer));
    }
  }
  let members: ts.NodeArray<ts.TypeElement> | null = null;
  const type = param.type;
  if (type && ts.isTypeLiteralNode(type)) members = type.members;
  else if (type && ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName)) {
    const decl = findTypeDeclaration(source, type.typeName.text);
    if (decl && ts.isInterfaceDeclaration(decl)) members = decl.members;
    else if (decl && ts.isTypeAliasDeclaration(decl) && ts.isTypeLiteralNode(decl.type)) members = decl.type.members;
  }
  const props: PropInfo[] = [];
  if (members) {
    for (const member of members) {
      if (!ts.isPropertySignature(member) || !member.name || !(ts.isIdentifier(member.name) || ts.isStringLiteral(member.name))) continue;
      const name = member.name.text;
      const docs = ts.getJSDocCommentsAndTags(member).map((d) => (typeof d.comment === "string" ? d.comment : "")).filter(Boolean);
      props.push({
        name,
        type: member.type ? member.type.getText(source) : "unknown",
        optional: Boolean(member.questionToken) || defaults.get(name) !== undefined,
        default: defaults.get(name),
        doc: docs[0],
        field: name === "children" || name === "className" ? null : fieldFor(name, member.type, source),
      });
    }
  } else {
    for (const [name, value] of defaults) {
      props.push({ name, type: typeof value === "undefined" ? "unknown" : typeof value, optional: value !== undefined, default: value, field: name === "children" || name === "className" ? null : typeof value === "number" ? { type: "number" } : typeof value === "boolean" ? { type: "boolean" } : { type: guessStringType(name) } });
    }
  }
  return props;
}

function findTypeDeclaration(source: ts.SourceFile, name: string): ts.InterfaceDeclaration | ts.TypeAliasDeclaration | null {
  for (const statement of source.statements) {
    if ((ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)) && statement.name.text === name) return statement;
  }
  return null;
}

function candidatesOf(file: NormalizedFile, source: ts.SourceFile, facts: FileFacts): ComponentCandidate[] {
  if (!/\.(tsx|jsx|js)$/i.test(file.path)) return [];
  const out: ComponentCandidate[] = [];
  const consider = (exportName: string, localName: string) => {
    if (!/^[A-Z]/.test(localName) && exportName !== "default") return;
    const fn = componentFunction(findDeclaration(source, localName));
    if (!fn || !returnsJsx(fn)) return;
    out.push({
      file: file.path,
      export: exportName,
      name: /^[A-Z]/.test(localName) ? localName : file.path.split("/").pop()!.replace(/\.\w+$/, ""),
      props: propsOf(fn, source),
      usesClientFeatures: facts.usesClientFeatures,
      hasUseClient: facts.hasUseClient,
    });
  };
  if (facts.defaultExport) consider("default", facts.defaultExport);
  for (const name of facts.namedExports) consider(name, name);
  return out;
}

/**
 * Analysiert alle Dateien. entryHint ("Datei" oder "Datei#Export") wählt die Einstiegskomponente,
 * sonst die Komponente, die nicht von anderen Dateien importiert wird (Wurzel des Importgraphs).
 */
export function analyze(files: readonly NormalizedFile[], allow: Allowlist, entryHint?: string, editorRoots?: ReadonlyMap<string, string>): AnalysisResult {
  const editor = detectEditorBlocks(files, { packages: allow.editorPackages ?? [] }, editorRoots);
  const editorFiles = editorFileSet(files, editor.blocks);
  const allFiles = files;
  files = files.filter((file) => !editorFiles.has(file.path));
  const paths = new Set(allFiles.map((file) => file.path));
  const violations: Violation[] = [...editor.violations];
  const notes: string[] = [];
  const packages = new Set<string>();
  const local = new Set<string>();
  const imported = new Set<string>();
  const candidates: ComponentCandidate[] = [];

  for (const file of files.filter((f) => CODE_EXT.test(f.path))) {
    const { source, facts } = scanFile(file, allow, paths, violations);
    for (const specifier of facts.imports) {
      if (specifier.startsWith(".")) {
        const target = resolveRelative(file.path, specifier, paths);
        if (target) imported.add(target);
      } else if (specifier.startsWith("@/")) local.add(specifier);
      else packages.add(packageName(specifier));
    }
    candidates.push(...candidatesOf(file, source, facts));
  }

  let entry: ComponentCandidate | null = null;
  if (entryHint) {
    const [hintFile, hintExport] = entryHint.split("#");
    entry = candidates.find((c) => c.file === hintFile && (!hintExport || c.export === hintExport)) ?? null;
    if (!entry) violations.push({ file: hintFile ?? "", line: 0, rule: "entry", message: `Keine exportierte React-Komponente in "${entryHint}" gefunden.` });
  } else {
    const roots = candidates.filter((c) => !imported.has(c.file));
    const pool = roots.length ? roots : candidates;
    entry = pool.find((c) => c.export === "default") ?? pool[0] ?? null;
    if (pool.length > 1) notes.push(`Mehrere mögliche Einstiegskomponenten: ${pool.map((c) => `${c.file}#${c.export}`).join(", ")}. Gewählt: ${entry?.file}#${entry?.export}.`);
  }
  if (!entry && candidates.length === 0) {
    violations.push({ file: "", line: 0, rule: "entry", message: "Keine exportierte React-Komponente gefunden (export default function … oder export function Name)." });
  }
  if (entry) {
    for (const prop of entry.props) {
      if (prop.field === null && !prop.optional && prop.name !== "children") {
        violations.push({ file: entry.file, line: 0, rule: "prop-unsupported", message: `Pflicht-Prop "${prop.name}" (${prop.type}) lässt sich nicht als Block-Feld abbilden. Bitte optional machen und einen Standardwert im Code setzen.` });
      } else if (prop.field === null && prop.name !== "children" && prop.name !== "className") {
        notes.push(`Prop "${prop.name}" (${prop.type}) wird nicht als Feld angeboten; die Komponente nutzt ihren Standardwert.`);
      }
    }
    if (entry.usesClientFeatures && !entry.hasUseClient) notes.push(`"use client" wird beim Build ergänzt (${entry.file} nutzt Hooks oder Event-Handler).`);
  }

  return {
    ok: violations.length === 0,
    violations,
    imports: { packages: [...packages].sort(), local: [...local].sort() },
    entry,
    candidates,
    notes,
    editorBlocks: editor.blocks,
  };
}

/** Ergänzt "use client" in Dateien mit Hooks/Event-Handlern (deterministische Transformation vor dem Build). */
export function ensureUseClient(file: NormalizedFile): NormalizedFile {
  if (!/\.(tsx|jsx|js|ts)$/i.test(file.path)) return file;
  const content = text(file);
  if (/^\s*(['"])use client\1/.test(content)) return file;
  const source = ts.createSourceFile(file.path, content, ts.ScriptTarget.Latest, true, scriptKind(file.path));
  let client = false;
  const visit = (node: ts.Node) => {
    if (client) return;
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && HOOK.test(node.expression.text)) client = true;
    else if (ts.isJsxAttribute(node) && ts.isIdentifier(node.name) && /^on[A-Z]/.test(node.name.text)) client = true;
    else ts.forEachChild(node, visit);
  };
  visit(source);
  return client ? { path: file.path, data: Buffer.from(`"use client";\n${content}`, "utf8") } : file;
}
