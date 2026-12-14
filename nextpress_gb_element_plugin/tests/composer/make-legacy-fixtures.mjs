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
 * Erzeugt tests/composer/legacy/*.html: Markup, wie es die ALTEN, handgeschriebenen Blöcke
 * (vor der Manifest-Migration) im Editor gespeichert haben. wp-parity.test.mjs prüft, dass
 * dieser Bestandsinhalt mit den generierten Manifest-Blöcken gültig bleibt.
 *
 * Einmalig ausgeführt gegen einen Build des Plugins vor der Migration:
 *   git archive b9b8d12 nextpress_gb_element_plugin | tar -x -C /tmp/legacy
 *   (cd /tmp/legacy/nextpress_gb_element_plugin && npm ci && npm run build)
 *   node tests/composer/make-legacy-fixtures.mjs /tmp/legacy/nextpress_gb_element_plugin/build
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { HERE, createEditor, registerBuiltBlock } from "./wp-env.mjs";

const legacyBuild = process.argv[2];
if (!legacyBuild) {
  console.error("Aufruf: node make-legacy-fixtures.mjs <pfad-zum-alten-build>");
  process.exit(1);
}

const env = createEditor();
for (const dir of ["carousel", "carousel-slide", "progress", "timeline-container", "timeline-item"]) {
  registerBuiltBlock(env, path.join(legacyBuild, dir), `http://localhost/wp-content/plugins/nextpress_gb_element_plugin/build/${dir}/index.js`);
}
const { createBlock, serialize } = env.window.wp.blocks;

// Attribute, wie sie der alte Editor typischerweise gespeichert hat (inkl. instanceId und Supports).
const blocks = [
  createBlock("nextpress-block/carousel", { cptId: 210, instanceId: "a1b2c3", initialIndex: 1, textColor: "vivid-red", fontSize: "large", className: "is-highlight", style: { css: "margin-top: 2rem;" } }, [
    createBlock("nextpress-block/carousel-slide", { cptId: 211, instanceId: "d4", label: "Projekt A", buttonLabel: "Ansehen", background: "https://example.com/a.jpg" }),
    createBlock("nextpress-block/carousel-slide", { cptId: 212, instanceId: "e5", label: "Projekt B", buttonLabel: "Los", background: "" }),
  ]),
  createBlock("core/paragraph", { content: "Zwischentext" }),
  createBlock("nextpress-block/progress", { cptId: 220, instanceId: "f6", value: 42 }),
  createBlock("nextpress-block/timeline-container", { cptId: 230, instanceId: "g7", textColor: "black" }, [
    createBlock("nextpress-block/timeline-item", { cptId: 231, instanceId: "h8", itemTitle: "2019", childIds: [null], childContent: "<p>Gründung</p>" }, [
      createBlock("core/paragraph", { content: "Gründung" }),
    ]),
    createBlock("nextpress-block/timeline-item", { cptId: 232, instanceId: "i9", itemTitle: "2024", childIds: [233], childContent: "" }, [
      createBlock("nextpress-block/progress", { cptId: 233, instanceId: "j0", value: 80 }),
    ]),
  ]),
  createBlock("nextpress-block/progress", { instanceId: "k1" }),
];

mkdirSync(path.join(HERE, "legacy"), { recursive: true });
writeFileSync(path.join(HERE, "legacy/legacy-blocks.html"), serialize(blocks));
console.log("legacy/legacy-blocks.html geschrieben");
