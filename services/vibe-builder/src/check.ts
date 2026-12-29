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
 * Alle Prüfungen eines Komponenten-Pakets an einer Stelle: statische Analyse (Importe, verbotene
 * APIs, Editor-Regeln), ESLint (Sicherheit/Korrektheit) und tsc. Genutzt von /analyze, /validate,
 * vom Build und vom lokalen Validator (`npm run vibe:validate`), damit alle dasselbe prüfen.
 */

import { analyze, type AnalysisResult, type Allowlist } from "./analyze.ts";
import { editorFileSet } from "./editor.ts";
import { lintFiles } from "./lint.ts";
import type { NormalizedFile } from "./sources.ts";
import { typecheckFiles } from "./typecheck.ts";

export interface CheckOptions {
  allow: Allowlist;
  /** wp-next-app mit node_modules (für tsc); ohne: kein Typecheck (nur Hinweis). */
  nextApp?: string;
  /** Ordner mit den node_modules für tsc, falls nicht in nextApp (Builder: Workspace). */
  nextModules?: string;
  entryHint?: string;
  editorRoots?: ReadonlyMap<string, string>;
}

export async function runChecks(files: readonly NormalizedFile[], options: CheckOptions): Promise<AnalysisResult> {
  const result = analyze(files, options.allow, options.entryHint, options.editorRoots);
  const violations = [...result.violations];
  const notes = [...result.notes];
  for (const hit of await lintFiles(files)) {
    if (hit.severity === "error") violations.push({ file: hit.file, line: hit.line, rule: hit.rule, message: hit.message });
    else notes.push(`${hit.file}:${hit.line}: ${hit.message}`);
  }
  if (options.nextApp) {
    const editor = editorFileSet(files, result.editorBlocks);
    const typed = typecheckFiles(files, options.nextApp, editor, options.nextModules ?? options.nextApp);
    violations.push(...typed.errors);
    notes.push(...typed.notes);
  } else {
    notes.push("Typecheck (tsc) übersprungen: wp-next-app mit node_modules nicht gefunden.");
  }
  return { ...result, ok: violations.length === 0, violations, notes };
}

/** Teil eines Manifests, der bestimmt, wie der Code einer Komponente geprüft wird. */
export interface ManifestCheckInput {
  render?: { component?: { file?: string; export?: string }; mapper?: string };
  block?: { root: string; dir: string };
}

/**
 * Prüfoptionen und -bewertung je Manifest, gemeinsam für Paket-Validator (package.ts) und Build
 * (pipeline.ts), damit ein gültiges Paket auch im Build durchgeht.
 */
export function manifestCheck(manifest: ManifestCheckInput) {
  const render = manifest.render;
  const renderFile = render?.component?.file ?? render?.mapper;
  const entryHint = renderFile
    ? `${renderFile}${render?.component && !render?.mapper ? `#${render.component.export === "default" || !render.component.export ? "default" : render.component.export}` : ""}`
    : undefined;
  const editorRoots = manifest.block ? new Map([[manifest.block.dir, manifest.block.root]]) : undefined;
  /** null: nicht melden; sonst Schwere. */
  const severity = (rule: string): "error" | "warning" | null => {
    if (!renderFile && rule === "entry") return null; // ohne render-Datei (z. B. Kind-Block) keine Einstiegskomponente nötig
    if (rule === "prop-unsupported") return render?.mapper ? null : "warning"; // Mapper bekommt ctx statt Feld-Props
    return "error";
  };
  return { renderFile, entryHint, editorRoots, severity };
}
