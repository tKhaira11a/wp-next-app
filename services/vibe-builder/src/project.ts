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
 * Suche im Projekt (wp-next-app/src) nach Dateien, die ein Paket importiert: Gibt es sie schon,
 * nutzt die AI sie über den Alias statt einer Kopie. Importierbar sind nur die freigegebenen
 * Aliase (allow.localPrefixes); andere Treffer werden mit importable:false gemeldet.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

export interface ProjectFile {
  /** Import-Pfad, z. B. "@/lib/utils" */
  alias: string;
  path: string;
  exports: string[];
  importable: boolean;
}

const CODE = /\.(tsx?|jsx?)$/;
const SKIP = new Set(["generated", "gql", "__vibe_check__"]);

function list(dir: string, base = ""): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name.startsWith(".") || SKIP.has(name)) continue;
    const abs = join(dir, name);
    if (statSync(abs).isDirectory()) out.push(...list(abs, `${base}${name}/`));
    else if (CODE.test(name) && !name.endsWith(".d.ts")) out.push(`${base}${name}`);
  }
  return out;
}

function exportsOf(path: string): string[] {
  const source = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true);
  const names: string[] = [];
  const exported = (node: ts.Node) => ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
  const isDefault = (node: ts.Node) => ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some((m) => m.kind === ts.SyntaxKind.DefaultKeyword);
  for (const node of source.statements) {
    if ((ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isEnumDeclaration(node)) && exported(node)) {
      names.push(isDefault(node) ? "default" : node.name?.text ?? "default");
    } else if (ts.isVariableStatement(node) && exported(node)) {
      for (const d of node.declarationList.declarations) if (ts.isIdentifier(d.name)) names.push(d.name.text);
    } else if (ts.isExportAssignment(node)) {
      names.push("default");
    } else if (ts.isExportDeclaration(node) && node.exportClause && ts.isNamedExports(node.exportClause)) {
      names.push(...node.exportClause.elements.map((e) => e.name.text));
    }
  }
  return [...new Set(names)];
}

export function findProjectFiles(nextApp: string, query: string, localPrefixes: readonly string[], limit = 20): ProjectFile[] {
  const src = join(nextApp, "src");
  const needle = query.trim().replace(/^@\//, "").replace(/\.(tsx?|jsx?)$/, "").toLowerCase();
  if (!needle) return [];
  const importable = (alias: string) => localPrefixes.some((prefix) => alias === prefix || (prefix.endsWith("/") && alias.startsWith(prefix)));
  const out: ProjectFile[] = [];
  for (const path of list(src)) {
    const alias = `@/${path.replace(/\.(tsx?|jsx?)$/, "").replace(/\/index$/, "")}`;
    const abs = join(src, path);
    const exports = exportsOf(abs);
    const hay = alias.toLowerCase();
    if (!hay.includes(needle) && !exports.some((name) => name.toLowerCase() === needle || name.toLowerCase() === needle.split("/").pop())) continue;
    out.push({ alias, path: `wp-next-app/src/${path}`, exports, importable: importable(alias) });
    if (out.length >= limit) break;
  }
  return out.sort((a, b) => Number(b.importable) - Number(a.importable));
}

/** Alle Module unter den freigegebenen Aliasen mit ihren Exporten (für die Spezifikation). */
export function importableModules(nextApp: string, localPrefixes: readonly string[]): ProjectFile[] {
  const src = join(nextApp, "src");
  const importable = (alias: string) => localPrefixes.some((prefix) => alias === prefix || (prefix.endsWith("/") && alias.startsWith(prefix)));
  return list(src)
    .map((path) => ({ path, alias: `@/${path.replace(/\.(tsx?|jsx?)$/, "").replace(/\/index$/, "")}` }))
    .filter((f) => importable(f.alias))
    .map((f) => ({ alias: f.alias, path: `wp-next-app/src/${f.path}`, exports: exportsOf(join(src, f.path)), importable: true }))
    .sort((a, b) => a.alias.localeCompare(b.alias));
}
