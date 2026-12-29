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
import { mkdtempSync, mkdirSync, readlinkSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { analyze } from "../src/analyze.ts";
import { draftManifest, metaKey } from "../src/manifest-draft.ts";
import { parseAssetFile, setPointer, wpCurrent, type PipelineConfig } from "../src/pipeline.ts";

const ROOT = resolve(import.meta.dirname, "../../..");
process.env.WORKSPACE = ROOT;
process.env.PRISTINE = ROOT;
process.env.REPO_DIR = mkdtempSync(join(tmpdir(), "repo-"));
const server = await import("../src/server.ts");
server.config.allowlist = { packages: ["react", "framer-motion"], localPrefixes: ["@/lib/utils"] };

const CARD = `"use client";
import { motion } from "framer-motion";
export interface PriceCardProps {
  /** Tarifname */
  title: string;
  price?: number;
  period?: "monat" | "jahr";
  ctaUrl?: string;
  features?: string[];
}
export default function PriceCard({ title, price = 29, period = "monat", ctaUrl = "/kontakt/" }: PriceCardProps) {
  return <motion.div className="np-price-card"><h3 className="np-price-card__title">{title}</h3><p>{price} € / {period}</p><a href={ctaUrl}>Buchen</a></motion.div>;
}`;
const b64 = (s: string) => Buffer.from(s).toString("base64");

test("Manifest-Entwurf aus der Analyse", () => {
  const result = analyze([{ path: "PriceCard.tsx", data: Buffer.from(CARD) }], server.config.allowlist);
  const manifest = draftManifest(result.entry!, { description: "Preis", whenToUse: "Tarife" }) as Record<string, any>;
  assert.equal(manifest.slug, "price-card");
  assert.equal(manifest.blockName, "nextpress-block/price-card");
  assert.deepEqual(manifest.cpt, { slug: "price_card", graphqlSingleName: "priceCard" });
  assert.equal(manifest.token.name, "PriceCard");
  assert.deepEqual(manifest.fields.map((f: any) => [f.key, f.type, f.required ?? false]), [
    ["title", "string", true],
    ["price", "number", false],
    ["period", "enum", false],
    ["cta_url", "url", false],
  ]);
  assert.equal(manifest.fields[0].label, "Tarifname");
  assert.deepEqual(manifest.render.props.ctaUrl, { field: "cta_url" });
  assert.deepEqual(manifest.render.component, { file: "PriceCard.tsx", export: "default" });
  assert.equal(metaKey("default"), "default_value");
});

test("Generator-Probelauf: gültiges Manifest", async () => {
  const result = analyze([{ path: "PriceCard.tsx", data: Buffer.from(CARD) }], server.config.allowlist);
  const manifest = draftManifest(result.entry!, { description: "Preis-Karte", whenToUse: "Für Tarife" });
  const out = await server.validate("price-card", manifest, [{ path: "PriceCard.tsx", content: b64(CARD) }]);
  assert.equal(out.ok, true, JSON.stringify(out.errors));
  assert.equal(out.registryEntry?.slug, "price-card");
  assert.ok((out.registryEntry as any).css.classes.includes("np-price-card__title"));
});

test("Generator-Probelauf: Kollision mit vorhandener Komponente und Schemafehler", async () => {
  const result = analyze([{ path: "PriceCard.tsx", data: Buffer.from(CARD) }], server.config.allowlist);
  const manifest = draftManifest(result.entry!, { description: "x", whenToUse: "y" }) as Record<string, any>;
  manifest.token = { name: "Hero" };
  manifest.cpt = { slug: "hero", graphqlSingleName: "hero" };
  const collision = await server.validate("price-card", manifest, [{ path: "PriceCard.tsx", content: b64(CARD) }]);
  assert.equal(collision.ok, false);
  assert.ok(collision.errors.some((e: string) => /hero/i.test(e)), JSON.stringify(collision.errors));
  const broken = await server.validate("price-card", { ...manifest, cpt: { slug: "Bad Slug", graphqlSingleName: "x" } }, [{ path: "PriceCard.tsx", content: b64(CARD) }]);
  assert.equal(broken.ok, false);
});

test("Generator-Probelauf: Eltern- und Kind-Block nur zusammen gültig (companions)", async () => {
  const { readdirSync, readFileSync, statSync } = await import("node:fs");
  const fixtureRoot = join(ROOT, "scripts/fixtures/custom-block");
  const files: { path: string; content: string }[] = [];
  const walk = (dir: string, rel: string) => {
    for (const name of readdirSync(dir)) {
      const abs = join(dir, name);
      if (statSync(abs).isDirectory()) walk(abs, `${rel}${name}/`);
      else files.push({ path: `${rel}${name}`, content: readFileSync(abs).toString("base64") });
    }
  };
  walk(join(fixtureRoot, "Skill-Liste"), "Skill-Liste/");
  const manifest = (slug: string) => JSON.parse(readFileSync(join(fixtureRoot, "manifests", `${slug}.json`), "utf8"));
  const saved = server.config.allowlist;
  server.config.allowlist = { ...saved, editorPackages: ["uuid", "@wordpress/icons"] };
  try {
    const alone = await server.validate("skill-list", manifest("skill-list"), files);
    assert.equal(alone.ok, false);
    assert.ok(alone.errors.some((e: string) => /skill-item/.test(e)), JSON.stringify(alone.errors));
    const parent = await server.validate("skill-list", manifest("skill-list"), files, server.config.allowlist, [{ slug: "skill-item", manifest: manifest("skill-item"), files }]);
    assert.equal(parent.ok, true, JSON.stringify(parent.errors));
    assert.equal((parent.registryEntry as any).editor, "custom");
    const child = await server.validate("skill-item", manifest("skill-item"), files, server.config.allowlist, [{ slug: "skill-list", manifest: manifest("skill-list"), files }]);
    assert.equal(child.ok, true, JSON.stringify(child.errors));
  } finally {
    server.config.allowlist = saved;
  }
});

test("index.asset.php wird als Text gelesen", () => {
  const parsed = parseAssetFile("<?php return array('dependencies' => array('react-jsx-runtime', 'wp-blocks', 'wp-element'), 'version' => 'b3211b29786fbddf611a');");
  assert.deepEqual(parsed, { dependencies: ["react-jsx-runtime", "wp-blocks", "wp-element"], version: "b3211b29786fbddf611a" });
  assert.deepEqual(parseAssetFile("<?php system('x');"), { dependencies: [], version: null });
});

test("Zeiger current: atomar setzen, entfernen, nur gültige IDs", () => {
  const dir = mkdtempSync(join(tmpdir(), "gen-"));
  mkdirSync(join(dir, "releases", "r1-abc"), { recursive: true });
  const config = { generatedDir: dir } as PipelineConfig;
  assert.equal(wpCurrent(config), null);
  setPointer(config, "current", "r1-abc");
  assert.equal(readlinkSync(join(dir, "current")), "releases/r1-abc");
  assert.equal(wpCurrent(config), "r1-abc");
  assert.throws(() => setPointer(config, "current", "../etc"));
  setPointer(config, "current", null);
  assert.equal(existsSync(join(dir, "current")), false);
});
