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
 * Passt eigener Gutenberg-Block-Code zum Block-Composer (nextpress_gb_element_plugin/includes/composer)?
 * Der Composer erzeugt beim Platzieren durch die AI genau das Markup des generierten Editors:
 * Kommentar-Delimiter mit cptId + Feld-Attributen und als Inhalt nur das Token. Öffnet der Editor
 * eine Seite, ruft Gutenberg save() auf und vergleicht; jede Abweichung macht den Block ungültig.
 * Außerdem: CPT-Slug, Meta-Keys und Token müssen zum Manifest passen, sonst verwirft die REST-API
 * Meta stillschweigend bzw. Next findet die Komponente nicht.
 */

import ts from "typescript";
import { EDITOR_RUNTIME, type EditorBlock } from "./editor.ts";
import type { NormalizedFile } from "./sources.ts";
import { text } from "./sources.ts";

export interface ComposerProblem {
  file: string;
  line: number;
  rule: string;
  severity: "error" | "warning";
  message: string;
}

type Manifest = Record<string, any>;

const camelCase = (key: string): string => key.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());

/** Erwartete save()-Ausgabe als Signatur ({id} = cptId, <IB/> = <InnerBlocks.Content />). */
export function expectedSaveSignature(manifest: Manifest): string {
  const name = String(manifest.token?.name ?? "");
  if (manifest.token?.style === "wrapped") return `[$${name}:{id}/]<div><IB/></div>[/${name}:{id}]`;
  return `[$${name}:{id}]` + (manifest.children || manifest.innerContent ? "<IB/>" : "");
}

/** Lesbare Form der Signatur für Meldungen. */
export const readableSignature = (signature: string): string =>
  signature.replaceAll("{id}", "{cptId}").replaceAll("<IB/>", "<InnerBlocks.Content />");

function isCptId(expression: ts.Expression): boolean {
  if (ts.isParenthesizedExpression(expression)) return isCptId(expression.expression);
  if (ts.isIdentifier(expression)) return expression.text === "cptId";
  return ts.isPropertyAccessExpression(expression) && expression.name.text === "cptId" && ts.isIdentifier(expression.expression) && expression.expression.text === "attributes";
}

function tagName(name: ts.JsxTagNameExpression): string {
  return name.getText();
}

/** JSX → Signatur. Unbekanntes wird als "?" markiert, damit der Vergleich fehlschlägt. */
function signatureOf(node: ts.Node): string {
  if (ts.isParenthesizedExpression(node)) return signatureOf(node.expression);
  if (ts.isJsxFragment(node)) return node.children.map(signatureOf).join("");
  if (ts.isJsxText(node)) return node.text.replace(/\s+/g, "");
  if (ts.isJsxExpression(node)) {
    if (!node.expression) return "";
    if (isCptId(node.expression)) return "{id}";
    if (ts.isStringLiteral(node.expression) || ts.isNoSubstitutionTemplateLiteral(node.expression)) return node.expression.text.replace(/\s+/g, "");
    return "{?}";
  }
  if (ts.isJsxSelfClosingElement(node)) {
    if (tagName(node.tagName) === "InnerBlocks.Content" && node.attributes.properties.length === 0) return "<IB/>";
    return `<${tagName(node.tagName)}?/>`;
  }
  if (ts.isJsxElement(node)) {
    const tag = tagName(node.openingElement.tagName);
    const attrs = node.openingElement.attributes.properties.length ? "?" : "";
    if (tag === "InnerBlocks.Content" && !attrs && node.children.every((c) => ts.isJsxText(c) && !c.text.trim())) return "<IB/>";
    return `<${tag}${attrs}>${node.children.map(signatureOf).join("")}</${tag}>`;
  }
  return "?";
}

/** Rumpf der default-exportierten save-Funktion finden. */
function saveFunction(source: ts.SourceFile): ts.FunctionLikeDeclaration | null {
  const local = new Map<string, ts.FunctionLikeDeclaration>();
  for (const statement of source.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name) local.set(statement.name.text, statement);
    if (ts.isVariableStatement(statement)) {
      for (const d of statement.declarationList.declarations) {
        if (ts.isIdentifier(d.name) && d.initializer && (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer))) local.set(d.name.text, d.initializer);
      }
    }
  }
  for (const statement of source.statements) {
    if (ts.isFunctionDeclaration(statement) && (ts.getModifiers(statement) ?? []).some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)) return statement;
    if (ts.isExportAssignment(statement) && !statement.isExportEquals) {
      const e = statement.expression;
      if (ts.isArrowFunction(e) || ts.isFunctionExpression(e)) return e;
      if (ts.isIdentifier(e)) return local.get(e.text) ?? null;
    }
  }
  return null;
}

/** Signatur der save()-Ausgabe oder Fehlertext. */
export function saveSignature(file: NormalizedFile): { signature: string; line: number } | { error: string; line: number } {
  const source = ts.createSourceFile(file.path, text(file), ts.ScriptTarget.Latest, true, ts.ScriptKind.JSX);
  const fn = saveFunction(source);
  if (!fn || !fn.body) return { error: "save.js exportiert keine save-Funktion (export default function save …).", line: 1 };
  const lineOf = (node: ts.Node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
  if (!ts.isBlock(fn.body)) return { signature: signatureOf(fn.body), line: lineOf(fn.body) };
  const returns: ts.ReturnStatement[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isFunctionLike(node) && node !== fn) return;
    if (ts.isReturnStatement(node)) returns.push(node);
    ts.forEachChild(node, visit);
  };
  visit(fn.body);
  if (returns.length !== 1 || !returns[0]!.expression) return { error: "save() muss genau eine return-Anweisung mit JSX haben (keine Verzweigungen).", line: lineOf(fn) };
  return { signature: signatureOf(returns[0]!.expression), line: lineOf(returns[0]!) };
}

/**
 * Alle Composer-Prüfungen für einen Block. files: Quelldateien der Komponente (relativ zu src/),
 * block: der erkannte Editor-Block (Ordner = manifest.block.dir).
 */
export function checkComposer(manifest: Manifest, block: EditorBlock, files: readonly NormalizedFile[]): ComposerProblem[] {
  const out: ComposerProblem[] = [];
  const byPath = new Map(files.map((f) => [f.path, f]));
  const at = (name: string) => (block.dir ? `${block.dir}/${name}` : name);
  const add = (file: string, line: number, rule: string, message: string, severity: "error" | "warning" = "error") => out.push({ file, line, rule, severity, message });

  // save.js: exakt das Token (+ InnerBlocks.Content)
  const saveFile = byPath.get(at("save.js"));
  const expected = expectedSaveSignature(manifest);
  if (!saveFile) {
    add(at("save.js"), 0, "composer-save", `save.js fehlt. save() muss genau ${readableSignature(expected)} ausgeben.`);
  } else {
    const result = saveSignature(saveFile);
    if ("error" in result) add(saveFile.path, result.line, "composer-save", result.error);
    else if (result.signature !== expected) {
      add(saveFile.path, result.line, "composer-save", `save() gibt ${readableSignature(result.signature)} aus, erwartet wird genau ${readableSignature(expected)} (ohne weiteres Markup, ohne useBlockProps).`);
    }
  }

  // block.json
  const jsonFile = byPath.get(at("block.json"));
  let json: Record<string, any> = {};
  try {
    json = jsonFile ? JSON.parse(text(jsonFile)) : {};
  } catch {
    /* meldet editor-block-json */
  }
  const jsonPath = at("block.json");
  if (json.name !== manifest.blockName) add(jsonPath, 0, "composer-block-name", `block.json "name" ist ${JSON.stringify(json.name ?? null)}, das Manifest nennt blockName "${manifest.blockName}".`);
  const parent = Array.isArray(json.parent) ? json.parent : [];
  if (manifest.parent ? !(parent.length === 1 && parent[0] === manifest.parent) : parent.length > 0) {
    add(jsonPath, 0, "composer-parent", manifest.parent ? `block.json "parent" muss ["${manifest.parent}"] sein (wie manifest.parent).` : 'block.json hat "parent", das Manifest nicht.');
  }
  const attributes: Record<string, any> = json.attributes && typeof json.attributes === "object" ? json.attributes : {};
  if (attributes.cptId?.type !== "number") add(jsonPath, 0, "composer-cptid", 'block.json braucht das Attribut "cptId" mit "type": "number".');
  for (const field of (manifest.fields ?? []) as Array<{ key: string; attribute?: string; type: string }>) {
    const name = field.attribute ?? camelCase(field.key);
    const type = field.type === "number" ? "number" : field.type === "boolean" ? "boolean" : "string";
    if (!attributes[name]) add(jsonPath, 0, "composer-attribute", `block.json fehlt das Attribut "${name}" (Feld "${field.key}"); der Composer schreibt die Feldwerte in diese Attribute.`);
    else if (attributes[name].type !== type) add(jsonPath, 0, "composer-attribute", `Attribut "${name}" hat "type": ${JSON.stringify(attributes[name].type)}, erwartet "${type}" (Feldtyp ${field.type}).`);
  }
  if (manifest.children?.idsAttribute && attributes[manifest.children.idsAttribute]?.type !== "array") {
    add(jsonPath, 0, "composer-attribute", `block.json braucht das Attribut "${manifest.children.idsAttribute}" (children.idsAttribute) mit "type": "array".`);
  }
  if (!attributes.style) add(jsonPath, 0, "composer-style", 'block.json ohne Attribut "style" ({"type":"object"}): Zusätzliches CSS, das die AI setzt, geht verloren.', "warning");

  // CPT, Meta, Token (was der Code schreibt)
  const meta = new Set<string>(["attributes"]);
  for (const field of (manifest.fields ?? []) as Array<{ key?: string }>) if (field.key) meta.add(field.key);
  if (manifest.children?.idsMetaKey) meta.add(manifest.children.idsMetaKey);
  if (manifest.innerContent?.contentMetaKey) meta.add(manifest.innerContent.contentMetaKey);
  if (manifest.innerContent?.idsMetaKey) meta.add(manifest.innerContent.idsMetaKey);
  for (const key of Object.keys(manifest.block?.extraMeta ?? {})) meta.add(key);
  const missing = block.metaKeys.filter((key) => !meta.has(key));
  if (missing.length) add(at("edit.js"), 0, "composer-meta", `Der Block schreibt die Meta-Felder ${missing.map((k) => `"${k}"`).join(", ")}, die im Manifest fehlen (als fields[].key, children.idsMetaKey oder block.extraMeta angeben).`);
  const cpt = manifest.cpt?.slug;
  if (block.cptSlugs.length && !block.cptSlugs.every((slug) => slug === cpt)) {
    add(at("edit.js"), 0, "composer-cpt", `Der Block speichert in den CPT ${block.cptSlugs.map((s) => `"${s}"`).join(", ")}, das Manifest nennt cpt.slug "${cpt}".`);
  }
  if (block.tokens.length && !block.tokens.includes(manifest.token?.name)) {
    add(at("save.js"), 0, "composer-token", `save.js schreibt das Token ${block.tokens.map((t) => `[$${t}:…]`).join(", ")}, das Manifest nennt token.name "${manifest.token?.name}".`);
  }

  // Sync: gemeinsamer Helfer statt eigener Kopien
  const editorFiles = files.filter((f) => (block.root ? f.path === block.root || f.path.startsWith(block.root + "/") : block.files.includes(f.path)) && /\.[jt]sx?$/.test(f.path));
  const sync = syncFacts(editorFiles);
  out.push(...sync.problems);
  if (sync.writes && !sync.importsSync && !sync.problems.length) {
    add(at("edit.js"), 0, "composer-sync", `Der Block schreibt CPT-Einträge ohne useCptSync aus "${EDITOR_RUNTIME}". Eigene Sync-Logik muss pro Block genau einen Eintrag anlegen und beim Öffnen einer Seite keinen neuen.`, "warning");
  }
  return out;
}

/**
 * Eigene Kopien gemeinsamer Helfer (editor-own-helper) und ob der Code CPT-Einträge schreibt
 * bzw. useCptSync aus @nextpress/editor nutzt.
 */
export function syncFacts(editorFiles: readonly NormalizedFile[]): { problems: ComposerProblem[]; importsSync: boolean; writes: boolean } {
  const problems: ComposerProblem[] = [];
  const add = (file: string, line: number, rule: string, message: string) => problems.push({ file, line, rule, severity: "error", message });
  let importsSync = false;
  let writes = false;
  for (const file of editorFiles) {
    const source = ts.createSourceFile(file.path, text(file), ts.ScriptTarget.Latest, true, ts.ScriptKind.JSX);
    const lineOf = (node: ts.Node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    if (/(^|\/)useCptSync\.[jt]sx?$/.test(file.path)) {
      add(file.path, 1, "editor-own-helper", `Eigene Kopie von useCptSync ist nicht erlaubt: import { useCptSync } from "${EDITOR_RUNTIME}" verwenden.`);
    }
    const visit = (node: ts.Node) => {
      if ((ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node)) && node.name && ts.isIdentifier(node.name) && node.name.text === "useCptSync") {
        add(file.path, lineOf(node), "editor-own-helper", `useCptSync wird hier selbst definiert. Den gemeinsamen Helfer aus "${EDITOR_RUNTIME}" importieren.`);
      }
      if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && node.moduleSpecifier.text === EDITOR_RUNTIME && /\buseCptSync\b/.test(node.getText(source))) importsSync = true;
      if (ts.isIdentifier(node) && node.text === "saveEntityRecord") writes = true;
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return { problems, importsSync, writes };
}
