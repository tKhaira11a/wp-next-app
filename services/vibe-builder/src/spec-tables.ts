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
 * Erzeugte Tabellen in docs/vibe-coder/COMPONENT-PACKAGE-SPEC.md (zwischen
 * <!-- BEGIN generated:NAME --> und <!-- END generated:NAME -->), damit Spezifikation und Prüfcode
 * nicht auseinanderlaufen. node src/spec-tables.ts --write | --check
 */

import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { NEXT_RULES } from "./analyze.ts";
import { EDITOR_RULES } from "./editor-rules.ts";
import { EDITOR_RUNTIME, EDITOR_RUNTIME_EXPORTS } from "./editor.ts";
import { LINT_RULES } from "./lint.ts";
import { PACKAGE_RULES } from "./package.ts";
import { importableModules } from "./project.ts";

const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");

export function specTables(root: string): Record<string, string> {
  const allow = JSON.parse(readFileSync(join(root, "docs/vibe-coder/npm-allowlist.json"), "utf8"));
  const pkg = JSON.parse(readFileSync(join(root, "wp-next-app/package.json"), "utf8"));
  const installed = { ...pkg.dependencies } as Record<string, string>;
  const css = readFileSync(join(root, "wp-next-app/app/globals.css"), "utf8");
  const theme = [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/@theme[^{]*{([\s\S]*?)\n}/g)].map((m) => m[1]).join("\n");
  const tokens = (prefix: string) => [...new Set([...theme.matchAll(new RegExp(`--${prefix}-([a-z0-9-]+)\\s*:`, "g"))].map((m) => m[1]!))].sort();
  const modules = importableModules(join(root, "wp-next-app"), allow.localPrefixes);
  return {
    "editor-rules": ["| Regel | Verboten | Grund |", "|---|---|---|", ...EDITOR_RULES.map((r) => `| \`${r.id}\` | ${cell(r.forbids)} | ${cell(r.reason)} |`)].join("\n"),
    "next-rules": ["| Regel | Verboten | Grund |", "|---|---|---|", ...NEXT_RULES.map((r) => `| \`${r.id}\` | ${cell(r.forbids)} | ${cell(r.reason)} |`)].join("\n"),
    "lint-rules": ["| ESLint-Regel | Stufe | Gilt für | Grund |", "|---|---|---|---|", ...Object.entries(LINT_RULES).map(([id, r]) => `| \`${id}\` | ${r.level === "error" ? "Fehler" : "Warnung"} | ${r.scope} | ${cell(r.reason)} |`)].join("\n"),
    "package-rules": ["| Regel | Bedeutung |", "|---|---|", ...PACKAGE_RULES.map((r) => `| \`${r.id}\` | ${cell(r.meaning)} |`)].join("\n"),
    "aliases": ["| Import | Exporte |", "|---|---|", ...modules.map((m) => `| \`${m.alias}\` | ${m.exports.map((e) => `\`${e}\``).join(", ")} |`)].join("\n"),
    "packages": ["| Paket | installierte Version |", "|---|---|", ...(allow.packages as string[]).filter((name) => installed[name] || installed[name.split("/")[0]!] || ["next/image", "next/link"].includes(name)).map((name) => `| \`${name}\` | ${installed[name] ?? installed[name.split("/")[0]!] ?? "(Teil von next)"} |`)].join("\n"),
    "theme": [
      "| Art | Tokens | Beispiele |",
      "|---|---|---|",
      `| Farben | ${tokens("color").map((t) => `\`${t}\``).join(", ")} | \`bg-card\`, \`text-muted-foreground\`, \`border-border\`, \`bg-primary-500/20\` |`,
      `| Radien | ${tokens("radius").map((t) => `\`${t}\``).join(", ")} | \`rounded-lg\`, \`rounded-xl\` |`,
      `| Schriften | ${tokens("font").map((t) => `\`${t}\``).join(", ")} | \`font-sans\`, \`font-display\` |`,
      `| Animation | ${tokens("animate").map((t) => `\`${t}\``).join(", ")} | \`animate-scroll\` |`,
    ].join("\n"),
    "editor-runtime": ["| Import aus \`" + EDITOR_RUNTIME + "\` | Zweck |", "|---|---|", ...EDITOR_RUNTIME_EXPORTS.map((name) => `| \`${name}\` | ${name === "useCptSync" ? "legt pro Block genau einen CPT-Eintrag an (nicht beim Öffnen einer Seite), aktualisiert ihn debounced bei echten Änderungen, erkennt kopierte Blöcke" : "CPT-IDs der Kind-Blöcke in Reihenfolge (für children.idsMetaKey, JSON-Array von Zahlen)"} |`)].join("\n"),
  };
}

export function applyTables(doc: string, tables: Record<string, string>): string {
  let out = doc;
  for (const [name, table] of Object.entries(tables)) {
    const re = new RegExp(`(<!-- BEGIN generated:${name} -->)[\\s\\S]*?(<!-- END generated:${name} -->)`);
    if (!re.test(out)) throw new Error(`Marker generated:${name} fehlt in der Spezifikation.`);
    out = out.replace(re, `$1\n${table}\n$2`);
  }
  return out;
}

if (import.meta.main) {
  const root = resolve(import.meta.dirname, "../../..");
  const file = join(root, "docs/vibe-coder/COMPONENT-PACKAGE-SPEC.md");
  const current = readFileSync(file, "utf8");
  const next = applyTables(current, specTables(root));
  if (process.argv.includes("--check")) {
    if (next !== current) {
      process.stderr.write("COMPONENT-PACKAGE-SPEC.md: erzeugte Tabellen veraltet (node services/vibe-builder/src/spec-tables.ts --write).\n");
      process.exit(1);
    }
  } else {
    writeFileSync(file, next);
  }
}
