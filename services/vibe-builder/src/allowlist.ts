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
 * Systemstand für Prüfungen, gemeinsam für Builder und lokalen Validator: Basis-Allowlist,
 * mitgelieferte Komponenten und der Snapshot einer Instanz (hochgeladene Komponenten, Freigaben).
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Allowlist } from "./analyze.ts";
import { normalizePackages, type ApprovedPackage } from "./packages.ts";
import type { RegistryComponent } from "./package.ts";

/** Basis-Allowlist: freigegebene Pakete, die in wp-next-app installiert sind, + Editor-Pakete des Block-Plugins. */
export function loadAllowlist(root: string): Allowlist {
  const data = JSON.parse(readFileSync(join(root, "docs/vibe-coder/npm-allowlist.json"), "utf8"));
  const pkg = JSON.parse(readFileSync(join(root, "wp-next-app/package.json"), "utf8"));
  const installed = new Set(Object.keys({ ...pkg.dependencies }));
  const packages = (data.packages as string[]).filter((name) => installed.has(name) || installed.has(name.split("/")[0]!) || ["next/image", "next/link"].includes(name));
  const blockPkg = JSON.parse(readFileSync(join(root, "nextpress_gb_element_plugin/package.json"), "utf8"));
  const editorPackages = Object.keys({ ...blockPkg.dependencies }).sort();
  return { packages, localPrefixes: data.localPrefixes, editorPackages };
}

export function registryEntry(manifest: Record<string, any>, origin: RegistryComponent["origin"]): RegistryComponent {
  return {
    slug: String(manifest.slug),
    origin,
    token: String(manifest.token?.name ?? ""),
    blockName: String(manifest.blockName ?? ""),
    cptSlug: String(manifest.cpt?.slug ?? ""),
    ...(origin === "uploaded" ? { manifest } : {}),
  };
}

/** Komponenten mit Manifest unter <dir>/<slug>/component.manifest.json. */
export function componentsIn(dir: string, origin: RegistryComponent["origin"]): RegistryComponent[] {
  if (!existsSync(dir)) return [];
  const out: RegistryComponent[] = [];
  for (const slug of readdirSync(dir).sort()) {
    const file = join(dir, slug, "component.manifest.json");
    if (!existsSync(file)) continue;
    try {
      out.push(registryEntry(JSON.parse(readFileSync(file, "utf8")), origin));
    } catch {
      /* kaputtes Manifest meldet der Generator */
    }
  }
  return out;
}

export const SNAPSHOT_KIND = "nextpress-package-snapshot";
export const SNAPSHOT_VERSION = 1;

export interface Snapshot {
  kind: typeof SNAPSHOT_KIND;
  snapshotVersion: number;
  createdAt: string;
  specVersions: number[];
  approvedPackages: ApprovedPackage[];
  localPrefixes: string[];
  components: Array<{ slug: string; origin: "builtin" | "uploaded"; token: string; blockName: string; cptSlug: string; manifest?: Record<string, any> }>;
}

/** Snapshot lesen und prüfen. Wirft Error mit verständlicher Meldung. */
export function readSnapshot(raw: string): Snapshot {
  let data: Snapshot;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error("Snapshot ist kein gültiges JSON.");
  }
  if (!data || data.kind !== SNAPSHOT_KIND) throw new Error(`Keine Snapshot-Datei (kind "${SNAPSHOT_KIND}" erwartet).`);
  if (data.snapshotVersion !== SNAPSHOT_VERSION) throw new Error(`Snapshot-Version ${data.snapshotVersion} wird nicht unterstützt (erwartet ${SNAPSHOT_VERSION}).`);
  return { ...data, approvedPackages: normalizePackages(data.approvedPackages), components: Array.isArray(data.components) ? data.components : [] };
}
