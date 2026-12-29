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
 * ESLint nur mit Sicherheits- und Korrektheitsregeln (keine Stilregeln), für Next- und Editor-Code.
 * Gemeinsam genutzt von /analyze, /validate, Build und `npm run vibe:validate`.
 */

import { ESLint, type Linter } from "eslint";
import tsParser from "@typescript-eslint/parser";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import type { NormalizedFile } from "./sources.ts";
import { text } from "./sources.ts";

export interface LintHit {
  file: string;
  line: number;
  rule: string;
  message: string;
  severity: "error" | "warning";
}

/** Die Regeln (auch für die Spec): Fehler blockieren, Warnungen nicht. */
export const LINT_RULES: Readonly<Record<string, { level: "error" | "warn"; scope: "alle" | "nur JavaScript"; reason: string }>> = {
  "no-eval": { level: "error", scope: "alle", reason: "führt Text als Code aus" },
  "no-implied-eval": { level: "error", scope: "alle", reason: "setTimeout/setInterval mit Text führen Code aus" },
  "no-new-func": { level: "error", scope: "alle", reason: "new Function führt Text als Code aus" },
  "no-script-url": { level: "error", scope: "alle", reason: "javascript:-Links führen Code aus" },
  "react-hooks/rules-of-hooks": { level: "error", scope: "alle", reason: "Hooks außerhalb von Komponenten oder in Bedingungen brechen React" },
  "react-hooks/exhaustive-deps": { level: "warn", scope: "alle", reason: "fehlende Abhängigkeiten in useEffect/useMemo führen zu veralteten Werten" },
  "no-undef": { level: "error", scope: "nur JavaScript", reason: "Tippfehler und fehlende Importe (in TypeScript prüft das tsc)" },
};

const SCRIPT = /\.(jsx?|mjs|tsx?)$/i;
const TS = /\.tsx?$/i;

function rules(js: boolean): Linter.RulesRecord {
  const out: Linter.RulesRecord = {};
  for (const [name, rule] of Object.entries(LINT_RULES)) {
    if (rule.scope === "nur JavaScript" && !js) continue;
    out[name] = rule.level;
  }
  return out;
}

const CONFIG: Linter.Config[] = [
  {
    files: ["**/*.js", "**/*.jsx", "**/*.mjs"],
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
      parserOptions: { ecmaFeatures: { jsx: true } },
      globals: { ...globals.browser, ...globals.es2021, wp: "readonly" },
    },
    plugins: { "react-hooks": reactHooks as never },
    rules: rules(true),
  },
  {
    files: ["**/*.ts", "**/*.tsx"],
    languageOptions: {
      parser: tsParser as never,
      ecmaVersion: "latest",
      sourceType: "module",
      parserOptions: { ecmaFeatures: { jsx: true } },
      // Für no-implied-eval (erkennt setTimeout & Co. nur als bekannte Globale).
      globals: { ...globals.browser, ...globals.es2021 },
    },
    plugins: { "react-hooks": reactHooks as never },
    rules: rules(false),
  },
];

let eslint: ESLint | null = null;

export async function lintFiles(files: readonly NormalizedFile[]): Promise<LintHit[]> {
  eslint ??= new ESLint({ overrideConfigFile: true, overrideConfig: CONFIG, cwd: "/", allowInlineConfig: false });
  const hits: LintHit[] = [];
  for (const file of files.filter((f) => SCRIPT.test(f.path))) {
    const results = await eslint.lintText(text(file), { filePath: `/package/${file.path}`, warnIgnored: false });
    for (const message of results.flatMap((r) => r.messages)) {
      hits.push({
        file: file.path,
        line: message.line ?? 0,
        rule: message.fatal ? "eslint-parse" : `eslint/${message.ruleId}`,
        message: message.fatal ? `Syntaxfehler: ${message.message}` : `${message.message} (${message.ruleId})`,
        severity: message.severity === 2 || message.fatal ? "error" : "warning",
      });
    }
  }
  return hits;
}

export const isTypeScript = (path: string) => TS.test(path);
