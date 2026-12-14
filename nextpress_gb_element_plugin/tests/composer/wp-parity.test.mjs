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
 * Parität PHP-Block-Composer ↔ Gutenberg aus WordPress (gepinnte Version).
 *
 * Lädt die originalen Editor-Bundles (wp-includes/js/dist) aus der WP-Version des Images
 * in jsdom, registriert Core-Blöcke und die GEBAUTEN Manifest-Blöcke (build/generated/*)
 * genau wie im Editor und prüft für jede Fixture unter tests/composer/fixtures/:
 *  1. parse() → alle Blöcke gültig (keine Validierungsfehler beim Öffnen im Editor),
 *  2. serialize(parse(x)) === x (Editor würde beim Speichern nichts ändern),
 *  3. CPT-Meta des Composers === buildMeta() aus edit.js.
 *
 * Voraussetzung: `npm run build`. WP wird bei Bedarf nach tests/.cache geladen.
 * Aufruf: npm run test:parity   (WP_VERSION=7.1.5 überschreibbar)
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { HERE, PLUGIN, createEditor, registerBuiltBlock } from "./wp-env.mjs";

/** buildMeta aus src/manifest-runtime/meta.js (ESM-Quelle) ohne Bundler laden. */
function loadMetaModule() {
  const source = readFileSync(path.join(PLUGIN, "src/manifest-runtime/meta.js"), "utf8");
  const names = [...source.matchAll(/^export const (\w+)/gm)].map((m) => m[1]);
  const cjs = source.replace(/^export const /gm, "const ") + `\nmodule.exports = { ${names.join(", ")} };`;
  const module = { exports: {} };
  vm.runInNewContext(cjs, { module, JSON, Number, String, Object, Array });
  return module.exports;
}

function setup() {
  const env = createEditor();
  const manifests = {};
  const generated = path.join(PLUGIN, "build/generated");
  if (!existsSync(generated)) throw new Error("build/generated fehlt – vorher `npm run build` ausführen.");
  for (const slug of readdirSync(generated).sort()) {
    const metadata = registerBuiltBlock(
      env,
      path.join(generated, slug),
      `http://localhost/wp-content/plugins/nextpress_gb_element_plugin/build/generated/${slug}/index.js`,
    );
    manifests[metadata.name] = JSON.parse(readFileSync(path.join(PLUGIN, "src/generated", slug, "manifest.json"), "utf8"));
  }
  return { wp: env.window.wp, manifests, meta: loadMetaModule() };
}

const compose = (file) =>
  JSON.parse(execFileSync("php", [path.join(HERE, "compose-fixture.php"), file], { encoding: "utf8" }));

/** Objekte aus dem jsdom-Realm in Node-Objekte überführen (deepStrictEqual vergleicht Prototypen). */
const plain = (value) => JSON.parse(JSON.stringify(value));

const flatten = (blocks) => blocks.flatMap((b) => [b, ...flatten(b.innerBlocks)]);

const env = setup();
const fixtures = readdirSync(path.join(HERE, "fixtures")).filter((f) => f.endsWith(".json")).sort();

test("alle Manifest-Blöcke sind im Editor registriert", () => {
  const registered = env.wp.blocks.getBlockTypes().map((b) => b.name);
  for (const name of Object.keys(env.manifests)) assert.ok(registered.includes(name), `${name} fehlt`);
});

for (const fixture of fixtures) {
  test(`Fixture ${fixture}`, async (t) => {
    const result = compose(path.join(HERE, "fixtures", fixture));
    const blocks = env.wp.blocks.parse(result.content);
    const all = flatten(blocks);

    await t.test("öffnet im Editor ohne Validierungsfehler", () => {
      assert.ok(all.length > 0);
      for (const block of all) {
        assert.equal(block.name === "core/missing", false, "unbekannter Block im Markup");
        assert.deepEqual(
          plain({ name: block.name, isValid: block.isValid, issues: (block.validationIssues ?? []).map(String) }),
          { name: block.name, isValid: true, issues: [] },
        );
      }
    });

    await t.test("Serialisierung des Editors ist byte-identisch", () => {
      assert.equal(env.wp.blocks.serialize(blocks), result.content);
    });

    await t.test("CPT-Meta entspricht edit.js (buildMeta)", () => {
      const byId = new Map(result.created.map((c) => [c.id, c]));
      const manifestBlocks = all.filter((b) => env.manifests[b.name]);
      assert.deepEqual(plain(manifestBlocks.map((b) => b.attributes.cptId)).sort(), [...byId.keys()].sort());
      for (const block of manifestBlocks) {
        const php = byId.get(block.attributes.cptId).meta;
        const js = plain(env.meta.buildMeta(env.manifests[block.name], block.attributes, block.innerBlocks, (b) =>
          env.wp.blocks.getSaveContent(b.name, b.attributes, b.innerBlocks),
        ));
        const { attributes: phpAttributes, ...phpRest } = php;
        const { attributes: jsAttributes, ...jsRest } = js;
        assert.deepEqual({ block: block.name, ...phpRest }, { block: block.name, ...jsRest });
        assert.deepEqual(JSON.parse(phpAttributes), JSON.parse(jsAttributes), `attributes-Meta von ${block.name}`);
      }
    });
  });
}

/* Bestandsinhalte: mit den alten, handgeschriebenen Blöcken erzeugtes Markup (make-legacy-fixtures.mjs). */
const legacyDir = path.join(HERE, "legacy");
for (const file of existsSync(legacyDir) ? readdirSync(legacyDir).filter((f) => f.endsWith(".html")).sort() : []) {
  test(`Bestandsinhalt ${file} öffnet mit den Manifest-Blöcken unverändert`, () => {
    const content = readFileSync(path.join(legacyDir, file), "utf8");
    const blocks = env.wp.blocks.parse(content);
    for (const block of flatten(blocks)) {
      assert.deepEqual(plain({ name: block.name, isValid: block.isValid }), { name: block.name, isValid: true });
    }
    assert.equal(env.wp.blocks.serialize(blocks), content);
  });
}
