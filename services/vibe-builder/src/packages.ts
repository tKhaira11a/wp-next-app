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
 * Vom Admin freigegebene npm-Pakete (M5). WordPress ist die Quelle der Freigaben; der Builder
 * installiert sie vor jedem Build in wp-next-app (exakte Version, ohne Install-Skripte, ohne
 * package.json/Lockfile zu ändern) und erlaubt sie in der Code-Prüfung.
 * Pakete, die wp-next-app schon als Abhängigkeit mitbringt, werden nie neu installiert: sie lassen
 * sich nur in genau der installierten Version freigeben (dann ohne Installation), damit eine Freigabe
 * nie eine vorhandene Version (z. B. react) ersetzt.
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Allowlist } from "./analyze.ts";
import { run, tail } from "./exec.ts";

export interface ApprovedPackage {
  name: string;
  version: string;
}

export const NAME_RE = /^(@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/;
export const VERSION_RE = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
const STATE_FILE = ".npvc-packages.json";

/** Fehlertext oder null, wenn Name und Version formal gültig sind. */
export function validatePackage(pkg: unknown): string | null {
  const p = pkg as Partial<ApprovedPackage> | null;
  if (!p || typeof p.name !== "string" || typeof p.version !== "string") return "Paketname und Version fehlen.";
  if (p.name.length > 214 || !NAME_RE.test(p.name)) return `Ungültiger Paketname: ${p.name}`;
  if (!VERSION_RE.test(p.version)) return `Bitte eine exakte Version angeben (z. B. 1.2.3), nicht "${p.version}".`;
  return null;
}

export function normalizePackages(list: unknown): ApprovedPackage[] {
  if (!Array.isArray(list)) return [];
  const out = new Map<string, ApprovedPackage>();
  for (const item of list) {
    if (validatePackage(item) === null) {
      const { name, version } = item as ApprovedPackage;
      out.set(name, { name, version });
    }
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Allowlist um freigegebene Pakete erweitern. */
export function withPackages(allow: Allowlist, packages: ApprovedPackage[]): Allowlist {
  return { ...allow, packages: [...new Set([...allow.packages, ...packages.map((p) => p.name)])] };
}

export function packageKey(list: ApprovedPackage[]): string {
  return list.map((p) => `${p.name}@${p.version}`).join(" ");
}

/** Installierte Version eines Pakets in <appDir>/node_modules, sonst null. */
export function installedVersion(appDir: string, name: string): string | null {
  try {
    const version = JSON.parse(readFileSync(join(appDir, "node_modules", name, "package.json"), "utf8")).version;
    return typeof version === "string" ? version : null;
  } catch {
    return null;
  }
}

/** Abhängigkeiten von wp-next-app (package.json): Name → Versionsbereich. */
export function basePackages(appDir: string): Record<string, string> {
  const pkg = JSON.parse(readFileSync(join(appDir, "package.json"), "utf8"));
  return { ...(pkg.devDependencies ?? {}), ...(pkg.dependencies ?? {}) };
}

/**
 * Installiert genau die freigegebenen Pakete in <workspace>/wp-next-app/node_modules.
 * Läuft als root (node_modules gehören root), aber ohne Install-Skripte. Ohne Änderung seit dem
 * letzten Mal passiert nichts.
 */
export async function ensurePackages(workspace: string, packages: ApprovedPackage[], log: (message: string) => Promise<void>): Promise<void> {
  const appDir = join(workspace, "wp-next-app");
  const stateFile = join(workspace, STATE_FILE);
  const wanted = packageKey(packages);
  const current = existsSync(stateFile) ? String(JSON.parse(readFileSync(stateFile, "utf8")).key ?? "") : "";
  if (wanted === current) return;
  const base = basePackages(appDir);
  // Mitgebrachte Pakete: nur die installierte Version ist freigebbar, installiert wird nichts.
  const mismatch = packages.filter((p) => base[p.name] !== undefined && installedVersion(appDir, p.name) !== p.version);
  if (mismatch.length) throw new Error(`Bereits in Next.js in anderer Version installiert: ${mismatch.map((p) => `${p.name} (${installedVersion(appDir, p.name)})`).join(", ")}`);
  const toInstall = packages.filter((p) => base[p.name] === undefined);
  await log(toInstall.length ? `Freigegebene npm-Pakete installieren: ${packageKey(toInstall)}` : "Freigegebene npm-Pakete abgleichen");
  // Ohne Argumente stellt npm den Stand des Lockfiles wieder her und entfernt nicht mehr freigegebene Pakete.
  const args = ["install", "--no-save", "--ignore-scripts", "--legacy-peer-deps", "--no-audit", "--no-fund", ...toInstall.map((p) => `${p.name}@${p.version}`)];
  const result = await run("npm", args, { cwd: appDir, env: { HOME: "/root", npm_config_cache: "/root/.npm" }, timeoutMs: 300_000 });
  if (result.code !== 0) throw new Error(`npm install fehlgeschlagen${result.timedOut ? " (Zeitlimit)" : ""}:\n${tail(result.output, 30)}`);
  writeFileSync(stateFile, JSON.stringify({ key: wanted, packages }));
}

export interface PackageInfo {
  name: string;
  version: string;
  license: string | null;
  deprecated: string | null;
  dependencies: string[];
  peerDependencies: Record<string, string>;
  unpackedSize: number | null;
  /** Peer-Abhängigkeiten, die wp-next-app nicht mitbringt (werden nicht automatisch installiert). */
  missingPeers: string[];
  /** In wp-next-app schon installiert: Freigabe ohne Installation. */
  preinstalled?: boolean;
}

/**
 * Prüft ein Paket (ohne etwas zu installieren): Pakete aus wp-next-app nur in der installierten
 * Version, alle anderen in der npm-Registry.
 */
export async function checkPackage(appDir: string, pkg: ApprovedPackage, alreadyAllowed: string[] = []): Promise<{ ok: true; info: PackageInfo } | { ok: false; error: string }> {
  const invalid = validatePackage(pkg);
  if (invalid) return { ok: false, error: invalid };
  if (pkg.name === "next" || pkg.name.startsWith("@next/")) {
    return { ok: false, error: "Next.js selbst lässt sich nicht freigeben (z. B. next/script würde fremde Skripte laden). Erlaubt bleiben next/image und next/link." };
  }
  if (alreadyAllowed.includes(pkg.name)) return { ok: false, error: `${pkg.name} ist bereits erlaubt (Basisliste) und muss nicht freigegeben werden.` };
  const base = basePackages(appDir);
  if (base[pkg.name] !== undefined) {
    const installed = installedVersion(appDir, pkg.name);
    if (installed !== pkg.version) {
      return { ok: false, error: `${pkg.name} ist in Next.js bereits in Version ${installed ?? base[pkg.name]} installiert. Bitte genau diese Version freigeben; eine andere Version würde die vorhandene ersetzen.` };
    }
    const meta = JSON.parse(readFileSync(join(appDir, "node_modules", pkg.name, "package.json"), "utf8"));
    return {
      ok: true,
      info: { name: pkg.name, version: installed, license: typeof meta.license === "string" ? meta.license : null, deprecated: null, dependencies: Object.keys(meta.dependencies ?? {}), peerDependencies: meta.peerDependencies ?? {}, unpackedSize: null, missingPeers: [], preinstalled: true },
    };
  }
  const result = await run("npm", ["view", `${pkg.name}@${pkg.version}`, "--json"], { cwd: "/tmp", env: { HOME: "/root", npm_config_cache: "/root/.npm" }, timeoutMs: 30_000 });
  if (result.code !== 0 || !result.output.trim()) {
    return { ok: false, error: /E404|404 Not Found|No match found/i.test(result.output) ? `${pkg.name}@${pkg.version} gibt es in der npm-Registry nicht.` : "Die npm-Registry ist nicht erreichbar." };
  }
  let data: Record<string, unknown>;
  try {
    const parsed = JSON.parse(result.output);
    data = Array.isArray(parsed) ? parsed[parsed.length - 1] : parsed;
  } catch {
    return { ok: false, error: "Unerwartete Antwort der npm-Registry." };
  }
  if (data.version !== pkg.version) return { ok: false, error: `${pkg.name}@${pkg.version} gibt es in der npm-Registry nicht.` };
  const peers = (data.peerDependencies ?? {}) as Record<string, string>;
  return {
    ok: true,
    info: {
      name: pkg.name,
      version: pkg.version,
      license: typeof data.license === "string" ? data.license : null,
      deprecated: typeof data.deprecated === "string" ? data.deprecated : null,
      dependencies: Object.keys((data.dependencies ?? {}) as object),
      peerDependencies: peers,
      unpackedSize: typeof (data.dist as { unpackedSize?: number } | undefined)?.unpackedSize === "number" ? (data.dist as { unpackedSize: number }).unpackedSize : null,
      missingPeers: Object.keys(peers).filter((name) => base[name] === undefined),
    },
  };
}
