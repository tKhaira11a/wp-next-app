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

import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ManifestError, camelCase, loadManifests } from "../src/manifest.ts";
import { generate } from "../src/generate.ts";

const ROOT = resolve(import.meta.dirname, "../../..");

/** Kopiert components/ in ein Temp-Verzeichnis und wendet eine Änderung an. */
function withComponents(mutate: (dir: string) => void): string {
  const dir = mkdtempSync(join(tmpdir(), "np-gen-"));
  cpSync(join(ROOT, "components"), dir, { recursive: true });
  mutate(dir);
  return dir;
}

function editManifest(dir: string, slug: string, edit: (m: Record<string, any>) => void) {
  const file = join(dir, slug, "component.manifest.json");
  const m = JSON.parse(readFileSync(file, "utf8"));
  edit(m);
  writeFileSync(file, JSON.stringify(m));
}

function problemsOf(dir: string): string[] {
  try {
    loadManifests(ROOT, dir);
    return [];
  } catch (e) {
    if (e instanceof ManifestError) return e.problems;
    throw e;
  }
}

test("camelCase entspricht der PHP-Feldbenennung", () => {
  assert.equal(camelCase("slide_ids"), "slideIds");
  assert.equal(camelCase("image_alt"), "imageAlt");
  assert.equal(camelCase("value"), "value");
});

test("Generierung ist deterministisch", () => {
  const a = generate(loadManifests(ROOT));
  const b = generate(loadManifests(ROOT));
  assert.deepEqual([...a.entries()], [...b.entries()]);
});

test("die Manifeste im Repo sind gültig", () => {
  assert.deepEqual(problemsOf(join(ROOT, "components")), []);
});

test("Schemafehler werden gemeldet", () => {
  const dir = withComponents((d) => editManifest(d, "hero", (m) => { m.cpt.slug = "dieser_name_ist_viel_zu_lang"; }));
  assert.ok(problemsOf(dir).some((p) => p.startsWith("hero/cpt/slug")), problemsOf(dir).join("\n"));
});

test("Kollision mit Bestands-CPT wird abgelehnt", () => {
  const dir = withComponents((d) => editManifest(d, "hero", (m) => { m.cpt.slug = "testimonial"; }));
  assert.ok(problemsOf(dir).some((p) => p.includes('CPT "testimonial" existiert bereits')));
});

test("Kollision mit Bestands-Block und -Token wird abgelehnt", () => {
  const dir = withComponents((d) => editManifest(d, "hero", (m) => { m.blockName = "nextpress-block/button"; m.token.name = "ButtonGrid"; }));
  const problems = problemsOf(dir);
  assert.ok(problems.some((p) => p.includes("existiert bereits als handgeschriebener Block")));
  assert.ok(problems.some((p) => p.includes('Token "ButtonGrid"')));
});

test("reservierte Meta-Keys werden abgelehnt", () => {
  const dir = withComponents((d) => editManifest(d, "hero", (m) => { m.fields[0].key = "attributes"; }));
  assert.ok(problemsOf(dir).length > 0);
});

test("Kind ohne Manifest und fehlende parent-Deklaration werden erkannt", () => {
  const dir = withComponents((d) => editManifest(d, "carousel-slide", (m) => { delete m.parent; }));
  assert.ok(problemsOf(dir).some((p) => p.includes('muss parent "nextpress-block/carousel" deklarieren')));
});

test("fehlende Komponenten-Datei wird erkannt", () => {
  const dir = withComponents((d) => editManifest(d, "hero", (m) => { m.render.component.file = "Fehlt.tsx"; }));
  assert.ok(problemsOf(dir).some((p) => p.includes("src/Fehlt.tsx fehlt")));
});

test("props verweisen nur auf existierende Felder", () => {
  const dir = withComponents((d) => editManifest(d, "hero", (m) => { m.render.props.foo = { field: "gibts_nicht" }; }));
  assert.ok(problemsOf(dir).some((p) => p.includes('unbekanntes Feld "gibts_nicht"')));
});

test("Registry enthält CSS-Ansatzpunkte (Wrapper + BEM-Klassen aus dem Quellcode)", () => {
  const registry = JSON.parse(generate(loadManifests(ROOT)).get("nextpress_gb_element_plugin/generated/registry.json")!) as {
    components: Array<{ slug: string; css: { root: string | null; classes: string[] } }>;
  };
  const css = Object.fromEntries(registry.components.map((c) => [c.slug, c.css]));
  assert.equal(css.hero!.root, ".np-component--hero");
  assert.ok(css.hero!.classes.includes("np-hero__headline"));
  assert.ok(!css.hero!.classes.some((c) => c.endsWith("--")), "dynamische Modifier-Präfixe nicht als Klasse");
  assert.equal(css["timeline-container"]!.root, ".np-component--timeline-container", "eigener Mapper mit Wrapper-Klasse");
  assert.equal(css["timeline-item"]!.root, null, "Kind ohne eigenen Wrapper");
});

// ---------------------------------------------------------------------------
// Eigener Gutenberg-Block (manifest.block)

const FIXTURE = join(ROOT, "scripts/fixtures/custom-block");

/** Legt die Fixture-Komponenten skill-list und skill-item wie der Builder an (src/ = Upload ohne Wurzelordner). */
function withCustomBlock(edit?: (slug: string, m: Record<string, any>) => void): string {
  return withComponents((dir) => {
    for (const slug of ["skill-list", "skill-item"]) {
      cpSync(join(FIXTURE, "Skill-Liste"), join(dir, slug, "src"), { recursive: true });
      const m = JSON.parse(readFileSync(join(FIXTURE, "manifests", `${slug}.json`), "utf8"));
      edit?.(slug, m);
      writeFileSync(join(dir, slug, "component.manifest.json"), JSON.stringify(m));
    }
  });
}

test("eigener Block: Editor-Code wird übernommen statt generiert, Next bekommt ihn nicht", () => {
  const dir = withCustomBlock();
  assert.deepEqual(problemsOf(dir), []);
  const out = generate(loadManifests(ROOT, dir));
  const base = "nextpress_gb_element_plugin/src/generated/skill-list";
  assert.ok(out.has(`${base}/skill-list/block.json`));
  assert.ok(out.has(`${base}/skill-list/editor.scss`));
  assert.ok(out.has(`${base}/hooks/useCptSync.js`));
  assert.ok(!out.has(`${base}/skill-item/block.json`), "fremder Block-Ordner gehört zum Kind");
  assert.ok(!out.has(`${base}/index.js`) && !out.has(`${base}/manifest.json`), "kein generierter Editor");
  assert.ok(out.has("nextpress_gb_element_plugin/src/generated/skill-item/skill-item/edit.js"));
  const next = [...out.keys()].filter((k) => k.startsWith("wp-next-app/src/components/generated/skill-list/"));
  assert.deepEqual(next, ["wp-next-app/src/components/generated/skill-list/NextjsAppComponenten/SkillList.tsx"]);

  const registry = JSON.parse(String(out.get("nextpress_gb_element_plugin/generated/registry.json")));
  const list = registry.components.find((c: any) => c.slug === "skill-list");
  assert.equal(list.blockDir, "build/generated/skill-list/skill-list");
  assert.equal(list.editor, "custom");
  assert.deepEqual(list.blockAttributeOrder, ["cptId", "instanceId", "tagId", "title", "skills"]);
  assert.deepEqual(list.meta, { list_title: "string", skill_items: "string", tagId: "string", attributes: "string" });
  assert.equal(registry.components.find((c: any) => c.slug === "hero").editor, "manifest");
});

test("eigener Block: block.json muss zum Manifest passen", () => {
  const dir = withCustomBlock((slug, m) => {
    if (slug === "skill-list") {
      m.blockName = "nextpress-block/skill-liste";
      m.fields[0].attribute = "headline";
    }
  });
  const problems = problemsOf(dir);
  assert.ok(problems.some((p) => p.includes('block.json "name" ist "nextpress-block/skill-list"')), problems.join("\n"));
  assert.ok(problems.some((p) => p.includes('Attribut "headline", das block.json nicht hat')), problems.join("\n"));
});

test("eigener Block: fehlende block.json, dir außerhalb von root und reservierte extraMeta", () => {
  const dir = withCustomBlock((slug, m) => {
    if (slug === "skill-item") m.block = { root: "GutenbergBlock/hooks", dir: "GutenbergBlock/skill-item" };
    if (slug === "skill-list") m.block.extraMeta = { class: "string" };
  });
  const problems = problemsOf(dir);
  assert.ok(problems.some((p) => p.startsWith("skill-item") && p.includes("liegt nicht in block.root")), problems.join("\n"));
  assert.ok(problems.some((p) => p.startsWith("skill-list/block/extraMeta")), problems.join("\n"));
});
