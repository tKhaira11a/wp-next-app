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
 * nextpress-gen [--root <repo>] [--components <dir>] [--check]
 *
 * Ohne --check: schreibt alle Artefakte und entfernt veraltete generierte Dateien.
 * Mit --check: schreibt nichts, Exit-Code 1, wenn der Stand auf der Platte abweicht.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ManifestError, loadManifests } from "./manifest.ts";
import { GENERATED_ROOTS, generate } from "./generate.ts";

function parseArgs(argv: string[]) {
  const args = { root: resolve(dirname(fileURLToPath(import.meta.url)), "../../.."), components: "", check: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--check") args.check = true;
    else if (argv[i] === "--root") args.root = resolve(argv[++i]);
    else if (argv[i] === "--components") args.components = resolve(argv[++i]);
    else throw new Error(`Unbekanntes Argument: ${argv[i]}`);
  }
  return args;
}

function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((e) => {
    const abs = join(dir, e);
    return statSync(abs).isDirectory() ? walk(abs) : [abs];
  });
}

export function run(argv: string[]): number {
  const args = parseArgs(argv);
  let output;
  try {
    const loaded = loadManifests(args.root, args.components || undefined);
    output = generate(loaded);
  } catch (e) {
    if (e instanceof ManifestError) {
      console.error(e.message);
      return 2;
    }
    throw e;
  }

  const existing = GENERATED_ROOTS.flatMap((r) => walk(join(args.root, r))).map((f) => relative(args.root, f));
  const stale = existing.filter((f) => !output.has(f));
  const changed = [...output].filter(([path, content]) => {
    const abs = join(args.root, path);
    if (!existsSync(abs)) return true;
    return typeof content === "string" ? readFileSync(abs, "utf8") !== content : !readFileSync(abs).equals(content);
  });

  if (args.check) {
    for (const [path] of changed) console.error(`veraltet: ${path}`);
    for (const path of stale) console.error(`überzählig: ${path}`);
    if (changed.length || stale.length) {
      console.error("Generierte Dateien sind nicht aktuell. Bitte `npm --prefix tools/nextpress-gen run generate` ausführen.");
      return 1;
    }
    console.log(`OK: ${output.size} generierte Dateien aktuell.`);
    return 0;
  }

  for (const [path, content] of changed) {
    const abs = join(args.root, path);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }
  for (const path of stale) rmSync(join(args.root, path));
  console.log(`${changed.length} Dateien geschrieben, ${stale.length} entfernt, ${output.size - changed.length} unverändert.`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = run(process.argv.slice(2));
}
