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

/** Paket-Vertrag: Referenzpakete (positiv), synthetische Negativ-Pakete, CLI (--json, Exit-Codes), Zip, Snapshot. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { crc32 } from "node:zlib";
import { componentsIn, readSnapshot } from "../src/allowlist.ts";
import { readZip } from "../src/zip.ts";

const ROOT = resolve(import.meta.dirname, "../../..");
const CLI = join(ROOT, "services/vibe-builder/src/validate-cli.ts");
const EXAMPLES = join(ROOT, "examples/component-packages");
const NEGATIVE = join(ROOT, "scripts/fixtures/negative");
const SNAPSHOT = join(EXAMPLES, "snapshot-mit-feature-liste.json");
// Der Validator braucht wp-next-app/node_modules (tsc); im Docker-Teststage fehlen sie.
const NO_NEXT = !existsSync(join(ROOT, "wp-next-app/node_modules/typescript")) || !existsSync(join(ROOT, "tools/nextpress-gen/node_modules")) || !existsSync(EXAMPLES);

interface CliResult {
  code: number;
  json: { ok: boolean; specVersion: number | null; variant: string | null; snapshot: unknown; components: Array<Record<string, unknown>>; problems: Array<{ file: string; line: number; rule: string; severity: string; message: string; hint: string | null }> };
}

function cli(args: string[]): Promise<CliResult> {
  return new Promise((done, fail) => {
    execFile(process.execPath, [CLI, ...args, "--json"], { cwd: ROOT, env: { ...process.env, INIT_CWD: ROOT }, maxBuffer: 8 * 1024 * 1024, timeout: 240_000 }, (error, stdout, stderr) => {
      const code = error ? (typeof error.code === "number" ? error.code : -1) : 0;
      try {
        done({ code, json: JSON.parse(stdout) });
      } catch {
        fail(new Error(`CLI ohne JSON (Exit ${code}): ${stderr || stdout}`));
      }
    });
  });
}

const errors = (r: CliResult) => r.json.problems.filter((p) => p.severity === "error");
const rules = (r: CliResult) => new Set(errors(r).map((p) => p.rule));
const show = (r: CliResult) => JSON.stringify(errors(r).map((p) => `${p.file}:${p.line} [${p.rule}] ${p.message}`), null, 1);

/** Minimales Zip (stored) für den Test. */
function makeZip(dir: string): Buffer {
  const files: Array<{ name: string; data: Buffer }> = [];
  const walk = (d: string) => {
    for (const name of readdirSync(d).sort()) {
      const abs = join(d, name);
      if (statSync(abs).isDirectory()) walk(abs);
      else files.push({ name: relative(dir, abs), data: readFileSync(abs) });
    }
  };
  walk(dir);
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name);
    const crc = crc32(f.data);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt32LE(crc, 14);
    head.writeUInt32LE(f.data.length, 18); head.writeUInt32LE(f.data.length, 22); head.writeUInt16LE(name.length, 26);
    local.push(head, name, f.data);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(20, 4); entry.writeUInt16LE(20, 6); entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(f.data.length, 20); entry.writeUInt32LE(f.data.length, 24); entry.writeUInt16LE(name.length, 28); entry.writeUInt32LE(offset, 42);
    central.push(entry, name);
    offset += 30 + name.length + f.data.length;
  }
  const size = central.reduce((s, b) => s + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(size, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, ...central, end]);
}

test("Zip-Leser liest stored-Archive", () => {
  const zip = makeZip(join(ROOT, "scripts/fixtures/negative/vertrag-verletzt"));
  const entries = readZip(zip);
  assert.ok(entries.some((e) => e.path === "zitat-falsch/component.manifest.json"));
  assert.ok(entries.every((e) => e.data.length > 0));
});

test("Snapshot-Fixture passt zum Referenzpaket A", () => {
  const snapshot = readSnapshot(readFileSync(SNAPSHOT, "utf8"));
  const fromPackage = componentsIn(join(EXAMPLES, "feature-liste"), "uploaded");
  for (const c of fromPackage) {
    const entry = snapshot.components.find((s) => s.slug === c.slug);
    assert.deepEqual(entry, c, `${c.slug}: Snapshot veraltet (Referenzpaket geändert?)`);
  }
  const builtin = componentsIn(join(ROOT, "components"), "builtin").map((c) => c.slug);
  assert.deepEqual(snapshot.components.filter((c) => c.origin === "builtin").map((c) => c.slug), builtin);
  assert.throws(() => readSnapshot(JSON.stringify({ kind: "anders" })), /Snapshot/);
});

test("Spezifikation: erzeugte Tabellen sind aktuell", { skip: NO_NEXT }, async () => {
  const { applyTables, specTables } = await import("../src/spec-tables.ts");
  const file = join(ROOT, "docs/vibe-coder/COMPONENT-PACKAGE-SPEC.md");
  const doc = readFileSync(file, "utf8");
  assert.equal(applyTables(doc, specTables(ROOT)), doc, "node services/vibe-builder/src/spec-tables.ts --write ausführen");
  for (const section of ["## 2. Archivstruktur", "### 2.3", "## 3. Manifest", "## 4.", "## 5.", "## 6.", "## 7.", "## 9.", "### 9.1", "## 10.", "## 11.", "## 13."]) {
    assert.ok(doc.includes(section), `Abschnitt ${section} fehlt (Hinweise im Validator verweisen darauf)`);
  }
});

test("Validator-CLI: Referenzpakete gültig, Negativ-Pakete abgelehnt", { skip: NO_NEXT, timeout: 600_000 }, async () => {
  const tmp = mkdtempSync(join(tmpdir(), "npvc-pkg-"));
  // specVersion 2 → abgelehnt
  const v2 = join(tmp, "v2");
  cpSync(join(EXAMPLES, "zitat-karte"), v2, { recursive: true });
  const manifestFile = join(v2, "zitat-karte/component.manifest.json");
  writeFileSync(manifestFile, readFileSync(manifestFile, "utf8").replace('"specVersion": 1', '"specVersion": 2'));
  // falsches save() in Variante B
  const badB = join(tmp, "bad-b");
  cpSync(join(EXAMPLES, "feature-liste-editor"), badB, { recursive: true });
  const saveFile = join(badB, "feature-liste-editor/src/editor/save.js");
  writeFileSync(saveFile, readFileSync(saveFile, "utf8").replace("<InnerBlocks.Content />", "<div><InnerBlocks.Content /></div>"));
  // Zip-Variante von C
  const zipFile = join(tmp, "zitat-karte.zip");
  writeFileSync(zipFile, makeZip(join(EXAMPLES, "zitat-karte")));

  const [a, aNoApproval, b, bNoSnapshot, c, cZip, neg1, neg2, version2, wrongB, missing] = await Promise.all([
    cli([join(EXAMPLES, "feature-liste"), "--approved", "dayjs@1.11.13"]),
    cli([join(EXAMPLES, "feature-liste")]),
    cli([join(EXAMPLES, "feature-liste-editor"), "--snapshot", SNAPSHOT]),
    cli([join(EXAMPLES, "feature-liste-editor")]),
    cli([join(EXAMPLES, "zitat-karte")]),
    cli([zipFile]),
    cli([join(NEGATIVE, "ohne-vertrag")]),
    cli([join(NEGATIVE, "vertrag-verletzt")]),
    cli([v2]),
    cli([badB, "--snapshot", SNAPSHOT]),
    cli([join(tmp, "gibt-es-nicht")]).catch((e: Error) => ({ code: 2, json: null, error: e }) as unknown as CliResult),
  ]);

  assert.equal(a.code, 0, show(a));
  assert.equal(a.json.variant, "A");
  assert.deepEqual(a.json.components.map((x) => x.slug).sort(), ["feature-eintrag", "feature-liste"]);
  assert.equal(aNoApproval.code, 1);
  assert.ok(rules(aNoApproval).has("dependency-unapproved"), show(aNoApproval));

  assert.equal(b.code, 0, show(b));
  assert.equal(b.json.variant, "B");
  assert.equal(b.json.components[0]?.update, true);
  assert.ok(rules(bNoSnapshot).has("editor-target-unknown"), show(bNoSnapshot));

  assert.equal(c.code, 0, show(c));
  assert.equal(c.json.variant, "C");
  assert.equal(cZip.code, 0, show(cZip));

  assert.equal(neg1.code, 1);
  for (const rule of ["package-manifest-missing", "import", "import-missing", "editor-import-missing", "editor-own-helper", "tsc"]) {
    assert.ok(rules(neg1).has(rule), `ohne-vertrag: ${rule} erwartet: ${show(neg1)}`);
  }
  assert.equal(neg2.code, 1);
  for (const rule of ["composer-save", "composer-token", "composer-block-name", "composer-cptid", "composer-attribute", "composer-meta", "composer-cpt", "editor-network", "editor-foreign-url", "dependency-version"]) {
    assert.ok(rules(neg2).has(rule), `vertrag-verletzt: ${rule} erwartet: ${show(neg2)}`);
  }
  assert.ok(rules(version2).has("spec-version"), show(version2));
  assert.match(errors(version2).find((p) => p.rule === "spec-version")!.message, /2/);
  assert.ok(rules(wrongB).has("composer-save"), show(wrongB));
  assert.equal(missing.code, 2);

  // stabile JSON-Struktur
  for (const r of [neg1, neg2]) {
    assert.deepEqual(Object.keys(r.json).sort(), ["components", "ok", "problems", "snapshot", "specVersion", "variant"]);
    for (const p of r.json.problems) {
      assert.deepEqual(Object.keys(p).sort(), ["file", "hint", "line", "message", "rule", "severity"]);
      assert.equal(typeof p.line, "number");
      assert.ok(p.severity === "error" || p.severity === "warning");
      assert.ok(p.message.length > 10);
    }
    assert.ok(errors(r).every((p) => p.hint), "jeder Fehler hat einen Hinweis");
  }
});

test("Validator-CLI: Tech-Stack-Archiv (lokal, falls vorhanden) wird abgelehnt", { skip: NO_NEXT || !existsSync(join(ROOT, "local-fixtures/Tech-Stack-Block.zip")), timeout: 300_000 }, async () => {
  const r = await cli([join(ROOT, "local-fixtures/Tech-Stack-Block.zip")]);
  assert.equal(r.code, 1);
  for (const rule of ["package-manifest-missing", "import", "editor-own-helper"]) assert.ok(rules(r).has(rule), show(r));
});

test("Build-Prüfung (pipeline) bewertet wie der Paket-Validator", { skip: NO_NEXT, timeout: 300_000 }, async () => {
  const { manifestCheck, runChecks } = await import("../src/check.ts");
  const { loadAllowlist } = await import("../src/allowlist.ts");
  const { withPackages } = await import("../src/packages.ts");
  const allow = withPackages(loadAllowlist(ROOT), [{ name: "dayjs", version: "1.11.13" }]);
  const components = [["feature-liste", "feature-liste"], ["feature-liste", "feature-eintrag"], ["zitat-karte", "zitat-karte"]];
  for (const [pkg, slug] of components) {
    const dir = join(EXAMPLES, pkg!, slug!);
    const manifest = JSON.parse(readFileSync(join(dir, "component.manifest.json"), "utf8"));
    const src = join(dir, "src");
    const files: Array<{ path: string; data: Buffer }> = [];
    const walk = (d: string) => {
      if (!existsSync(d)) return;
      for (const name of readdirSync(d).sort()) {
        const abs = join(d, name);
        if (statSync(abs).isDirectory()) walk(abs);
        else files.push({ path: relative(src, abs), data: readFileSync(abs) });
      }
    };
    walk(src);
    const checks = manifestCheck(manifest);
    const result = await runChecks(files, { allow, nextApp: join(ROOT, "wp-next-app"), entryHint: checks.entryHint, editorRoots: checks.editorRoots });
    const blocking = result.violations.filter((v) => checks.severity(v.rule) === "error");
    assert.deepEqual(blocking, [], `${slug}: ${JSON.stringify(blocking)}`);
  }
});
