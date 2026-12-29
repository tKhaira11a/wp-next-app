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
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { analyze, type Allowlist } from "../src/analyze.ts";
import { detectEditorBlocks } from "../src/editor.ts";
import { draftBlockManifests } from "../src/manifest-draft.ts";
import { normalizeSources, type NormalizedFile } from "../src/sources.ts";

const FIXTURE = resolve(import.meta.dirname, "../../../scripts/fixtures/custom-block/Skill-Liste");
const ALLOW: Allowlist = { packages: ["react"], localPrefixes: ["@/lib/utils"], editorPackages: ["uuid", "@wordpress/icons"] };

function list(dir: string, base = ""): string[] {
  return readdirSync(dir).flatMap((entry) => (statSync(join(dir, entry)).isDirectory() ? list(join(dir, entry), `${base}${entry}/`) : [`${base}${entry}`]));
}

/** Fixture wie ein Zip-Upload (mit Wurzelordner), danach normalisiert. */
function fixture(extra: Record<string, string> = {}): NormalizedFile[] {
  const files = list(FIXTURE).map((path) => ({ path: `Skill-Liste/${path}`, content: readFileSync(join(FIXTURE, path)).toString("base64") }));
  for (const [path, content] of Object.entries(extra)) files.push({ path: `Skill-Liste/${path}`, content: Buffer.from(content).toString("base64") });
  return normalizeSources(files).files;
}

test("SCSS ist als Upload erlaubt", () => {
  assert.doesNotThrow(() => fixture());
});

test("Editor-Code wird erkannt und nicht nach den Next-Regeln geprüft", () => {
  const result = analyze(fixture(), ALLOW);
  assert.deepEqual(result.violations, []);
  assert.equal(result.entry?.file, "NextjsAppComponenten/SkillList.tsx");
  const [item, list] = result.editorBlocks;
  assert.equal(list!.dir, "GutenbergBlock/skill-list");
  assert.equal(list!.root, "GutenbergBlock");
  assert.deepEqual(list!.cptSlugs, ["skill_list"]);
  assert.deepEqual(list!.metaKeys, ["attributes", "list_title", "skill_items", "tagId"]);
  assert.deepEqual(list!.tokens, ["SkillList"]);
  assert.ok(list!.files.includes("GutenbergBlock/hooks/useCptSync.js"));
  assert.ok(list!.files.includes("GutenbergBlock/skill-list/editor.scss"));
  assert.deepEqual(item!.parent, ["nextpress-block/skill-list"]);
});

test("Editor-Code darf den Editor-Ordner nicht verlassen und keine fremden Pakete laden", () => {
  const files = fixture({
    "GutenbergBlock/skill-list/extra.js": "import x from '../../NextjsAppComponenten/SkillList';\nimport fs from 'fs';\nimport y from 'left-pad';\nconst z = require(name);\nexport default [x, fs, y, z, import.meta.url];\n",
    "GutenbergBlock/skill-list/more.scss": "@use 'sass:math';\n@import '/etc/passwd';\n.a { background: url(../../../secret.png); }\n",
  });
  const index = files.find((f) => f.path === "GutenbergBlock/skill-list/index.js")!;
  index.data = Buffer.concat([index.data, Buffer.from("\nimport './extra';\nimport './more.scss';\n")]);
  const { violations } = detectEditorBlocks(files, { packages: ["uuid"] }, new Map([["GutenbergBlock/skill-list", "GutenbergBlock"]]));
  const rules = violations.map((v) => v.rule).sort();
  assert.deepEqual(rules, ["editor-absolute", "editor-dynamic-import", "editor-import-meta", "editor-import-missing", "editor-node", "editor-outside-root", "editor-package"]);
});

test("SCSS in Next-Komponenten wird mit klarer Meldung abgelehnt", () => {
  const result = analyze(fixture({ "NextjsAppComponenten/style.scss": ".x{}", "NextjsAppComponenten/Uses.tsx": "import './style.scss';\nexport default function Uses() { return null; }\n" }), ALLOW);
  assert.ok(result.violations.some((v) => v.rule === "scss-next"), JSON.stringify(result.violations));
});

test("Manifest-Entwürfe je Block mit Eltern/Kind, Meta-Feldern und Token", () => {
  const result = analyze(fixture(), ALLOW);
  const drafts = draftBlockManifests(result.editorBlocks, result.entry);
  const list = drafts.find((m) => m.slug === "skill-list") as Record<string, any>;
  const item = drafts.find((m) => m.slug === "skill-item") as Record<string, any>;
  assert.deepEqual(list.cpt, { slug: "skill_list", graphqlSingleName: "skillList" });
  assert.equal(list.token.name, "SkillList");
  assert.deepEqual(list.children, { block: "nextpress-block/skill-item", idsMetaKey: "skill_items", idsAttribute: "skills" });
  assert.deepEqual(list.block, { root: "GutenbergBlock", dir: "GutenbergBlock/skill-list", extraMeta: { tagId: "string" } });
  assert.deepEqual(list.fields, [{ key: "list_title", attribute: "title", type: "string", label: "Title", default: "" }]);
  assert.equal(list.render.component.file, "NextjsAppComponenten/SkillList.tsx");
  assert.equal(item.parent, "nextpress-block/skill-list");
  assert.deepEqual(item.render, { factory: false });
  assert.deepEqual(item.fields.map((f: any) => f.key), ["skill_level", "skill_name"]);
});
