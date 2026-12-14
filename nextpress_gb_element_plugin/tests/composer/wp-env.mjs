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
 * Lädt die originalen Gutenberg-Bundles einer WordPress-Version (wp-includes/js/dist) in jsdom.
 * Gemeinsame Basis für wp-parity.test.mjs und make-legacy-fixtures.mjs.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const require = createRequire(import.meta.url);
const { JSDOM, VirtualConsole } = require("jsdom");

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const PLUGIN = path.resolve(HERE, "../..");
const WP_VERSION = process.env.WP_VERSION ?? "7.1.5";
const CACHE = path.join(PLUGIN, "tests/.cache");
const WP_INCLUDES = path.join(CACHE, `wordpress-${WP_VERSION}`, "wordpress/wp-includes");

function ensureWordPress() {
  if (existsSync(path.join(WP_INCLUDES, "js/dist/blocks.js"))) return;
  const dir = path.join(CACHE, `wordpress-${WP_VERSION}`);
  mkdirSync(dir, { recursive: true });
  const zip = path.join(dir, "wp.zip");
  execFileSync("curl", ["-fsSL", "-o", zip, `https://wordpress.org/wordpress-${WP_VERSION}.zip`]);
  execFileSync("unzip", ["-q", "-o", zip, "wordpress/wp-includes/js/dist/*", "wordpress/wp-includes/assets/*", "-d", dir]);
}

export const phpJson = (code) => JSON.parse(execFileSync("php", ["-r", code], { encoding: "utf8" }));

/** Lädt WP-Skripte in Abhängigkeitsreihenfolge in das jsdom-Fenster. */
export function createEditorWindow() {
  ensureWordPress();
  const packages = phpJson(`echo json_encode(include ${JSON.stringify(path.join(WP_INCLUDES, "assets/script-loader-packages.php"))});`);
  // CSS-Parserwarnungen von jsdom (moderne Editor-Styles) ausblenden, echte Fehler weiterreichen.
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("jsdomError", (e) => {
    if (!String(e.message).includes("Could not parse CSS")) console.error(e);
  });
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { runScripts: "outside-only", url: "http://localhost/", virtualConsole });
  const { window } = dom;
  Object.assign(window, { TextEncoder, TextDecoder, structuredClone, fetch: () => Promise.reject(new Error("offline")) });
  if (!window.crypto?.randomUUID) Object.defineProperty(window, "crypto", { value: globalThis.crypto });
  window.matchMedia ??= () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} });
  window.requestAnimationFrame ??= (cb) => setTimeout(cb, 0);
  window.cancelAnimationFrame ??= (id) => clearTimeout(id);
  window.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
  window.IntersectionObserver ??= class { observe() {} unobserve() {} disconnect() {} };
  window.wpApiSettings = { root: "http://localhost/wp-json/", nonce: "x" };

  const vendor = {
    react: "vendor/react.js",
    "react-dom": "vendor/react-dom.js",
    "react-jsx-runtime": "vendor/react-jsx-runtime.js",
    lodash: "vendor/lodash.js",
    moment: "vendor/moment.js",
    "regenerator-runtime": "vendor/regenerator-runtime.js",
  };
  const loaded = new Set();
  const load = (handle) => {
    if (loaded.has(handle)) return;
    loaded.add(handle);
    if (handle === "wp-polyfill" || handle.startsWith("wp-polyfill-")) return;
    let file;
    if (vendor[handle]) {
      file = vendor[handle];
      if (handle !== "react" && handle.startsWith("react")) load("react");
    }
    else if (handle.startsWith("wp-")) {
      file = `${handle.slice(3)}.js`;
      for (const dep of packages[file]?.dependencies ?? []) load(dep);
    } else throw new Error(`Unbekanntes Skript-Handle: ${handle}`);
    const abs = path.join(WP_INCLUDES, "js/dist", file);
    if (!existsSync(abs)) throw new Error(`Skript fehlt: ${abs}`);
    runScript(abs);
  };
  // Als Skript (nicht per eval) ausführen: "use strict"-Bundles deklarieren ihre globalen vars sonst nur lokal.
  const context = dom.getInternalVMContext();
  const runScript = (file) => vm.runInContext(readFileSync(file, "utf8"), context, { filename: file });
  return { window, load, runScript };
}

/** Registriert einen gebauten Block (Verzeichnis mit block.json, index.js, index.asset.php). */
export function registerBuiltBlock(env, dir, scriptUrl) {
  const metadata = JSON.parse(readFileSync(path.join(dir, "block.json"), "utf8"));
  const asset = phpJson(`echo json_encode(include ${JSON.stringify(path.join(dir, "index.asset.php"))});`);
  asset.dependencies.forEach(env.load);
  // Wie register_block_type() in PHP: Server-Definition vor dem Editor-Skript bereitstellen.
  env.window.wp.blocks.unstable__bootstrapServerSideBlockDefinitions({ [metadata.name]: metadata });
  // Wie im Editor per <script src> geladen (webpack ermittelt daraus den publicPath für Assets).
  const tag = env.window.document.createElement("script");
  tag.src = scriptUrl;
  env.window.document.head.appendChild(tag);
  env.runScript(path.join(dir, "index.js"));
  return metadata;
}

/** Editor-Umgebung mit Core-Blöcken. */
export function createEditor() {
  const env = createEditorWindow();
  env.load("wp-blocks");
  env.load("wp-block-library");
  env.window.wp.blockLibrary.registerCoreBlocks();
  return env;
}
