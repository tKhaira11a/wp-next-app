#!/usr/bin/env node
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
 * Lokaler Validator für Komponenten-Pakete (Paket-Vertrag, docs/vibe-coder/COMPONENT-PACKAGE-SPEC.md).
 * Führt validatePackage() aus, also dieselben Prüfungen wie der Builder vor dem Upload-Ergebnis.
 *
 *   npm run vibe:validate -- <ordner|paket.zip> [--json] [--snapshot snapshot.json] [--approved name@1.2.3 …]
 *
 * --snapshot   Systemstand einer Instanz (Vibe-Coder → Komponenten → Snapshot herunterladen):
 *              hochgeladene Komponenten (für Variante B und Querbezüge) und freigegebene Pakete.
 * --approved   Zusätzlich als freigegeben behandeln (z. B. vor der Freigabe auf der Instanz).
 * --json       Stabile Ausgabe für Schleifen mit einer KI: {ok, specVersion, variant, components, problems[]}
 *              mit problems[] = {file, line, rule, severity, message, hint}.
 * Exit-Code: 0 = gültig, 1 = Fehler im Paket, 2 = Aufruf- oder Umgebungsfehler.
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { componentsIn, loadAllowlist, readSnapshot, type Snapshot } from "./allowlist.ts";
import { normalizePackages, type ApprovedPackage } from "./packages.ts";
import { validatePackage, type GeneratorApi, type PackageResult, type RegistryComponent } from "./package.ts";
import { normalizeSources, SourceError, type SourceFile } from "./sources.ts";
import { readZip } from "./zip.ts";

const MAX_BYTES = 5 * 1024 * 1024;
const IGNORED_ZIP = /(^|\/)(__MACOSX\/|\._|\.DS_Store$)/;

function usage(message?: string): never {
  if (message) process.stderr.write(`${message}\n\n`);
  process.stderr.write("Aufruf: npm run vibe:validate -- <ordner|paket.zip> [--json] [--snapshot datei.json] [--approved name@1.2.3 …]\n");
  process.exit(2);
}

function parseArgs(argv: string[]) {
  const out = { target: "", json: false, snapshot: "", approved: [] as string[] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--json") out.json = true;
    else if (arg === "--snapshot") out.snapshot = argv[++i] ?? usage("--snapshot braucht eine Datei.");
    else if (arg === "--approved") out.approved.push(argv[++i] ?? usage("--approved braucht name@version."));
    else if (arg === "-h" || arg === "--help") usage();
    else if (arg.startsWith("--")) usage(`Unbekannte Option ${arg}`);
    else if (!out.target) out.target = arg;
    else usage(`Nur ein Paket angeben (${arg}).`);
  }
  if (!out.target) usage();
  return out;
}

/** Dateien wie beim Upload: Zip-Einträge bzw. Ordnerinhalt (ohne versteckte Dateien). */
function readPackage(target: string): SourceFile[] {
  const raw: Array<{ path: string; data: Buffer }> = [];
  if (statSync(target).isDirectory()) {
    const walk = (dir: string, base: string) => {
      for (const name of readdirSync(dir).sort()) {
        if (name.startsWith(".")) continue;
        if (name === "node_modules") throw new SourceError("Bitte das Paket ohne node_modules prüfen bzw. hochladen.");
        const abs = join(dir, name);
        if (statSync(abs).isDirectory()) walk(abs, `${base}${name}/`);
        else raw.push({ path: `${base}${name}`, data: readFileSync(abs) });
      }
    };
    walk(target, "");
  } else if (/\.zip$/i.test(target)) {
    for (const entry of readZip(readFileSync(target))) {
      if (IGNORED_ZIP.test(entry.path)) continue;
      if (/(^|\/)node_modules\//.test(entry.path)) throw new SourceError("Bitte das Archiv ohne node_modules hochladen.");
      raw.push(entry);
    }
  } else {
    throw new SourceError("Bitte einen Ordner oder ein .zip-Archiv angeben.");
  }
  const total = raw.reduce((sum, f) => sum + f.data.length, 0);
  if (total > MAX_BYTES) throw new SourceError("Die Dateien sind zusammen zu groß (max. 5 MB).");
  return raw.map((f) => ({ path: f.path, content: f.data.toString("base64") }));
}

function format(result: PackageResult, snapshot: Snapshot | null): string {
  const lines: string[] = [];
  const errors = result.problems.filter((p) => p.severity === "error");
  const warnings = result.problems.filter((p) => p.severity === "warning");
  lines.push(result.ok ? "✔ Paket ist gültig." : "✖ Paket ist ungültig.");
  if (result.components.length) {
    lines.push(`  Variante ${result.variant}, specVersion ${result.specVersion}: ${result.components.map((c) => `${c.slug} (${c.variant}${c.update ? ", Update" : ""})`).join(", ")}`);
  }
  lines.push(snapshot ? `  Systemstand: Snapshot vom ${snapshot.createdAt}` : "  Systemstand: nur dieses Repo (ohne --snapshot keine hochgeladenen Komponenten und Freigaben der Instanz).");
  for (const [title, list] of [["Fehler", errors], ["Warnungen", warnings]] as const) {
    if (!list.length) continue;
    lines.push("", `${title} (${list.length}):`);
    for (const p of list) {
      lines.push(`  ${p.file || "(Paket)"}${p.line ? `:${p.line}` : ""}  [${p.rule}] ${p.message}`);
      if (p.hint) lines.push(`      → ${p.hint}`);
    }
  }
  return lines.join("\n") + "\n";
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const here = dirname(fileURLToPath(import.meta.url));
  const repoRoot = resolve(here, "../../..");
  const target = resolve(process.env.INIT_CWD ?? process.cwd(), args.target);
  if (!existsSync(target)) usage(`${args.target} gibt es nicht.`);
  const nextApp = join(repoRoot, "wp-next-app");
  if (!existsSync(join(nextApp, "node_modules", "typescript"))) usage("wp-next-app/node_modules fehlt (für tsc): einmal \"npm ci\" in wp-next-app ausführen.");
  if (!existsSync(join(repoRoot, "tools/nextpress-gen/node_modules"))) usage("tools/nextpress-gen/node_modules fehlt: einmal \"npm ci\" in tools/nextpress-gen ausführen.");

  let snapshot: Snapshot | null = null;
  if (args.snapshot) snapshot = readSnapshot(readFileSync(resolve(process.env.INIT_CWD ?? process.cwd(), args.snapshot), "utf8"));
  const extra: ApprovedPackage[] = args.approved.map((spec) => {
    const at = spec.lastIndexOf("@");
    return { name: spec.slice(0, at), version: spec.slice(at + 1) };
  });
  const approved = normalizePackages([...(snapshot?.approvedPackages ?? []), ...extra]);
  if (extra.length && approved.length < (snapshot?.approvedPackages.length ?? 0) + extra.length - 1) usage("--approved: name@version mit exakter Version angeben (z. B. gsap@3.13.0).");

  const builtin = componentsIn(join(repoRoot, "components"), "builtin");
  const uploaded: RegistryComponent[] = (snapshot?.components ?? [])
    .filter((c) => c.origin === "uploaded" && !builtin.some((b) => b.slug === c.slug))
    .map((c) => ({ slug: c.slug, origin: "uploaded", token: c.token, blockName: c.blockName, cptSlug: c.cptSlug, manifest: c.manifest }));

  const manifestModule = await import(join(repoRoot, "tools/nextpress-gen/src/manifest.ts"));
  const generateModule = await import(join(repoRoot, "tools/nextpress-gen/src/generate.ts"));
  const generator: GeneratorApi = {
    loadManifests: manifestModule.loadManifests,
    generate: generateModule.generate,
    specVersionProblem: manifestModule.specVersionProblem,
    manifestValidator: manifestModule.manifestValidator,
  };

  const { files } = normalizeSources(readPackage(target));
  const result = await validatePackage(files, {
    repoRoot,
    generator,
    base: loadAllowlist(repoRoot),
    approved,
    nextApp,
    nextModules: nextApp,
    registry: [...builtin, ...uploaded],
  });
  if (args.json) {
    process.stdout.write(JSON.stringify({
      ok: result.ok,
      specVersion: result.specVersion,
      variant: result.variant,
      snapshot: snapshot ? { createdAt: snapshot.createdAt } : null,
      components: result.components.map((c) => ({ folder: c.folder, slug: c.slug, variant: c.variant, update: c.update })),
      problems: result.problems.map((p) => ({ file: p.file, line: p.line, rule: p.rule, severity: p.severity, message: p.message, hint: p.hint ?? null })),
    }, null, 2) + "\n");
  } else {
    process.stdout.write(format(result, snapshot));
  }
  process.exit(result.ok ? 0 : 1);
}

main().catch((error) => {
  if (error instanceof SourceError) {
    // Paketfehler (Pfade, Endungen, Größen): wie ein ungültiges Paket behandeln
    const problem = { file: "", line: 0, rule: "package-files", severity: "error", message: error.message, hint: "SPEC §2 Archivstruktur und erlaubte Dateitypen." };
    if (process.argv.includes("--json")) process.stdout.write(JSON.stringify({ ok: false, specVersion: null, variant: null, snapshot: null, components: [], problems: [problem] }, null, 2) + "\n");
    else process.stdout.write(`✖ Paket ist ungültig.\n  [${problem.rule}] ${problem.message}\n`);
    process.exit(1);
  }
  process.stderr.write(`Validator-Fehler: ${(error as Error).message}\n`);
  process.exit(2);
});
