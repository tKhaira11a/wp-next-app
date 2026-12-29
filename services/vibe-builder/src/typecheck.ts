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
 * tsc für die Next-Komponente eines Pakets, gegen die Einstellungen und Typen von wp-next-app.
 *
 * Die Paketdateien liegen nur im Speicher (unter wp-next-app/src/__vibe_check__/), es wird nichts
 * in den Workspace geschrieben; alles andere (node_modules, @/…) liest tsc von der Platte.
 * Editor-Code (JavaScript) prüft tsc nicht, dafür gibt es ESLint und die Editor-Regeln.
 * Fehlen Typen eines npm-Pakets (z. B. freigegeben, aber noch nicht installiert), ist das nur ein Hinweis:
 * welche Pakete erlaubt sind, prüft die Import-Prüfung.
 */

import ts from "typescript";
import { dirname, join } from "node:path";
import type { NormalizedFile } from "./sources.ts";
import { text } from "./sources.ts";

export interface TypeHit {
  file: string;
  line: number;
  rule: "tsc";
  message: string;
}

export interface TypecheckResult {
  errors: TypeHit[];
  notes: string[];
}

const TS = /\.tsx?$/i;
const MISSING_MODULE = new Set([2307, 7016]);

/**
 * nextApp: wp-next-app mit tsconfig.json und src/ (für Aliase); modules: Ordner, dessen
 * node_modules genutzt werden (im Builder liegen Quellen und node_modules getrennt).
 */
export function typecheckFiles(files: readonly NormalizedFile[], nextApp: string, exclude: ReadonlySet<string> = new Set(), modules: string = nextApp): TypecheckResult {
  const roots = files.filter((f) => TS.test(f.path) && !exclude.has(f.path));
  if (!roots.some((f) => TS.test(f.path) && !/\.d\.ts$/.test(f.path))) return { errors: [], notes: [] };
  const base = join(nextApp, "src", "__vibe_check__");
  const virtual = new Map<string, string>();
  for (const file of files) if (TS.test(file.path) || /\.(json)$/i.test(file.path)) virtual.set(join(base, file.path), text(file));

  const configPath = join(nextApp, "tsconfig.json");
  if (!ts.sys.fileExists(configPath)) throw new Error(`tsconfig.json fehlt in ${nextApp}`);
  const config = ts.readConfigFile(configPath, ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(config.config ?? {}, ts.sys, nextApp);
  const options: ts.CompilerOptions = { ...parsed.options, noEmit: true, incremental: false, tsBuildInfoFile: undefined, skipLibCheck: true, allowJs: false };

  const host = ts.createCompilerHost(options, true);
  const ownModules = join(nextApp, "node_modules");
  const mapped = (name: string) => (modules !== nextApp && (name === ownModules || name.startsWith(ownModules + "/")) ? join(modules, name.slice(nextApp.length)) : name);
  const read = host.readFile.bind(host);
  const exists = host.fileExists.bind(host);
  const getSourceFile = host.getSourceFile.bind(host);
  host.readFile = (name) => virtual.get(name) ?? read(mapped(name));
  host.fileExists = (name) => virtual.has(name) || exists(mapped(name));
  if (host.realpath) {
    const realpath = host.realpath.bind(host);
    host.realpath = (name) => (virtual.has(name) ? name : realpath(mapped(name)));
  }
  host.getSourceFile = (name, language, onError, create) =>
    virtual.has(name) ? ts.createSourceFile(name, virtual.get(name)!, language, true) : getSourceFile(mapped(name), language, onError, create);
  const dirs = new Set([...virtual.keys()].flatMap((name) => {
    const out: string[] = [];
    for (let dir = dirname(name); dir.startsWith(base); dir = dirname(dir)) out.push(dir);
    return out;
  }));
  const directoryExists = host.directoryExists?.bind(host);
  host.directoryExists = (name) => dirs.has(name) || name === base || (directoryExists ? directoryExists(mapped(name)) : ts.sys.directoryExists(mapped(name)));

  const envFile = join(nextApp, "next-env.d.ts");
  const rootNames = [...(ts.sys.fileExists(envFile) ? [envFile] : []), ...roots.map((f) => join(base, f.path))];
  const program = ts.createProgram({ rootNames, options, host });
  const errors: TypeHit[] = [];
  const notes = new Set<string>();
  for (const diagnostic of ts.getPreEmitDiagnostics(program)) {
    if (!diagnostic.file || !diagnostic.file.fileName.startsWith(base + "/")) continue;
    const path = diagnostic.file.fileName.slice(base.length + 1);
    if (exclude.has(path)) continue;
    const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n");
    if (MISSING_MODULE.has(diagnostic.code)) {
      const specifier = /['"]([^'"]+)['"]/.exec(message)?.[1] ?? "";
      if (specifier && !specifier.startsWith(".") && !specifier.startsWith("@/")) {
        notes.add(`Typen von "${specifier}" nicht geprüft (Paket noch nicht installiert).`);
        continue;
      }
    }
    if (diagnostic.category !== ts.DiagnosticCategory.Error) continue;
    const line = diagnostic.start !== undefined ? diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start).line + 1 : 0;
    errors.push({ file: path, line, rule: "tsc", message: `TS${diagnostic.code}: ${message.split("\n")[0]}` });
  }
  return { errors, notes: [...notes] };
}
