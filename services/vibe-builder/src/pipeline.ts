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
 * Build-Pipeline (ADR-4): Komponenten → Prüfung → Generator → WP-Blöcke → Schema-Stage →
 * next build → Next-Release umschalten (Runner) → WP-Release aktivieren → Prüfung → Git-Commit.
 * Scheitert ein Schritt vor dem Umschalten, bleibt das Live-System unverändert; scheitert er
 * danach, werden Next und WP auf die vorherigen Releases zurückgesetzt (Akzeptanzkriterium 5).
 */

import { chownSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ensureUseClient, type Allowlist } from "./analyze.ts";
import { runChecks } from "./check.ts";
import { run, tail } from "./exec.ts";
import { ensurePackages, normalizePackages, withPackages, type ApprovedPackage } from "./packages.ts";
import { normalizeSources, type SourceFile } from "./sources.ts";

export interface JobComponent {
  slug: string;
  manifest: Record<string, unknown>;
  files: SourceFile[];
  /** M7: Stand vor den AI-Anpassungen (Upload + nachgereichte Dateien); wird zuerst committet. */
  baseFiles?: SourceFile[];
  /** M7: Änderungen der AI gegenüber baseFiles (für die Commit-Nachricht). */
  changes?: Array<{ path: string; action: string; from?: string; reason?: string }>;
}

export interface Job {
  id: number;
  kind: "deploy" | "rollback" | "rebuild";
  components?: JobComponent[];
  /** Hochgeladene Komponenten, die entfernt werden (M5). */
  remove?: string[];
  /** Vom Admin freigegebene npm-Pakete (M5); vollständige Liste, nicht nur Änderungen. */
  packages?: ApprovedPackage[];
  /** revertBase (M7): Stand vor dem Deploy; zurückgenommen wird alles von revertBase bis revertSha. */
  rollback?: { revertSha: string | null; revertBase?: string | null; wpRelease: string | null; nextRelease: string | null };
  author?: { name: string; email: string };
  message?: string;
  buildEnv?: Record<string, string>;
}

export interface JobResult {
  status: "succeeded" | "failed" | "rolled_back";
  error?: string;
  wpRelease?: string | null;
  nextRelease?: string | null;
  previousWp?: string | null;
  previousNext?: string | null;
  gitSha?: string | null;
  /** M7: HEAD vor dem Deploy (bei zwei Commits: Upload + AI-Anpassungen). */
  gitBase?: string | null;
}

export interface PipelineConfig {
  /** Arbeitsverzeichnis mit node_modules (root-eigen) und Quellordnern (pro Job neu). */
  workspace: string;
  /** Unveränderte Quellordner aus dem Image (ohne node_modules). */
  pristine: string;
  /** Git-Repo der hochgeladenen Komponenten (components/<slug>/). */
  repo: string;
  /** Volume nextpress_generated (WP). */
  generatedDir: string;
  /** Volume next_releases (Release-Runner). */
  releasesDir: string;
  /** Interne Next-URL für den Smoke-Test, z. B. http://wp-next-nextjs:3000 */
  nextUrl: string;
  /** Nicht geheime Build-Variablen (NEXT_PUBLIC_*, CSP, Bild-Hosts). */
  buildEnv: Record<string, string>;
  allowlist: Allowlist;
  /** Besitzer der Next-Releases (Runner im Next-Container). */
  releaseOwner?: { uid: number; gid: number } | null;
  /** Build-User für schreibbare Quellordner im Workspace. */
  buildUser?: { uid: number; gid: number } | null;
  switchTimeoutMs?: number;
  keepReleases?: number;
}

export interface PipelineHooks {
  progress(step: string, message: string, log?: string): Promise<void>;
  /** WP: Schema neu aufbauen (nach Änderung von staged/current). */
  flushSchema(): Promise<void>;
  /** WP: Sind die Blöcke dieser Slugs registriert? Liefert fehlende Slugs. */
  verifyBlocks(slugs: string[]): Promise<string[]>;
}

/** Quellordner im Workspace, die pro Job aus pristine neu aufgebaut werden. */
export const PROJECT_DIRS = ["wp-next-app", "nextpress_gb_element_plugin", "tools/nextpress-gen", "components", "docs/vibe-coder"];
const RELEASE_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

export class StepError extends Error {
  readonly step: string;
  readonly log?: string;
  constructor(step: string, message: string, log?: string) {
    super(message);
    this.step = step;
    this.log = log;
  }
}

// ---------------------------------------------------------------------------
// Zeiger und Releases

export function wpCurrent(config: PipelineConfig): string | null {
  return pointer(config, "current");
}

function pointer(config: PipelineConfig, name: string): string | null {
  const link = join(config.generatedDir, name);
  try {
    const target = readlinkSync(link);
    const id = target.split("/").pop() ?? "";
    return RELEASE_ID.test(id) && existsSync(join(config.generatedDir, "releases", id)) ? id : null;
  } catch {
    return null;
  }
}

/** Atomar umschalten (Symlink anlegen + rename); null entfernt den Zeiger. */
export function setPointer(config: PipelineConfig, name: string, id: string | null): void {
  const link = join(config.generatedDir, name);
  if (id === null) {
    // Symlink selbst entfernen (rmSync folgt Verzeichnis-Links)
    if (lstatSync(link, { throwIfNoEntry: false })) unlinkSync(link);
    return;
  }
  if (!RELEASE_ID.test(id)) throw new Error(`Ungültige Release-ID ${id}`);
  const tmp = `${link}.${process.pid}.tmp`;
  if (lstatSync(tmp, { throwIfNoEntry: false })) unlinkSync(tmp);
  symlinkSync(`releases/${id}`, tmp);
  renameSync(tmp, link);
}

export function nextCurrent(config: PipelineConfig): string | null {
  try {
    const data = JSON.parse(readFileSync(join(config.releasesDir, "current.json"), "utf8"));
    return typeof data.id === "string" ? data.id : null;
  } catch {
    return null;
  }
}

function readStatus(config: PipelineConfig): Record<string, unknown> | null {
  try {
    return JSON.parse(readFileSync(join(config.releasesDir, "status.json"), "utf8"));
  } catch {
    return null;
  }
}

/** Fordert beim Runner ein Release an und wartet auf das Ergebnis. */
export async function switchNext(config: PipelineConfig, id: string, requestId: string): Promise<void> {
  const pending = join(config.releasesDir, "pending.json");
  const tmp = `${pending}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ id, requestId }));
  if (config.releaseOwner) chownSync(tmp, config.releaseOwner.uid, config.releaseOwner.gid);
  renameSync(tmp, pending);
  const deadline = Date.now() + (config.switchTimeoutMs ?? 240_000);
  while (Date.now() < deadline) {
    const status = readStatus(config);
    if (status && status.requestId === requestId && (status.state === "ok" || status.state === "failed")) {
      if (status.state === "ok") return;
      throw new StepError("switch", `Next.js hat das Release abgelehnt: ${String(status.error ?? "unbekannter Fehler")}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  rmSync(pending, { force: true });
  throw new StepError("switch", "Der Release-Runner hat nicht geantwortet (Zeitlimit). Läuft der Next-Container?");
}

function pruneDir(dir: string, protectedIds: (string | null | undefined)[], keep: number): void {
  if (!existsSync(dir)) return;
  const ids = readdirSync(dir)
    .filter((name) => RELEASE_ID.test(name) && !name.startsWith("base-"))
    .map((id) => ({ id, mtime: statSync(join(dir, id)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime)
    .map((entry) => entry.id);
  const keepSet = new Set([...protectedIds.filter(Boolean), ...ids.slice(0, keep)]);
  for (const id of ids) if (!keepSet.has(id)) rmSync(join(dir, id), { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// Git

async function git(config: PipelineConfig, args: string[]): Promise<string> {
  const result = await run("git", args, { cwd: config.repo, env: { GIT_TERMINAL_PROMPT: "0" } });
  if (result.code !== 0) throw new StepError("git", `git ${args[0]} fehlgeschlagen`, tail(result.output));
  return result.output.trim();
}

export async function ensureRepo(config: PipelineConfig): Promise<void> {
  mkdirSync(join(config.repo, "components"), { recursive: true });
  if (!existsSync(join(config.repo, ".git"))) {
    await git(config, ["init", "-q", "-b", "main"]);
    writeFileSync(join(config.repo, "README.md"), "# NextPress: hochgeladene Komponenten\n\nVom vibe-builder verwaltet (ein Commit pro Deploy).\n");
    await git(config, ["add", "-A"]);
    await git(config, ["-c", "user.name=vibe-builder", "-c", "user.email=vibe-builder@localhost", "commit", "-q", "-m", "Initialer Stand"]);
  }
}

async function gitReset(config: PipelineConfig): Promise<void> {
  await git(config, ["reset", "-q", "--hard", "HEAD"]).catch(() => undefined);
  await git(config, ["clean", "-q", "-fd"]).catch(() => undefined);
}

export function repoSlugs(config: PipelineConfig): string[] {
  const dir = join(config.repo, "components");
  return existsSync(dir) ? readdirSync(dir).filter((name) => existsSync(join(dir, name, "component.manifest.json"))).sort() : [];
}

// ---------------------------------------------------------------------------
// Workspace

/** Quellordner aus pristine neu aufbauen (node_modules bleiben, gehören root). */
export function resetWorkspace(config: PipelineConfig): void {
  for (const rel of PROJECT_DIRS) {
    const target = join(config.workspace, rel);
    const source = join(config.pristine, rel);
    mkdirSync(target, { recursive: true });
    for (const entry of readdirSync(target)) {
      if (entry !== "node_modules") rmSync(join(target, entry), { recursive: true, force: true });
    }
    if (existsSync(source)) {
      for (const entry of readdirSync(source)) {
        if (entry !== "node_modules") cpSync(join(source, entry), join(target, entry), { recursive: true });
      }
    }
    if (config.buildUser) chownTree(target, config.buildUser, ["node_modules"]);
  }
}

function chownTree(path: string, owner: { uid: number; gid: number }, skip: string[] = []): void {
  chownSync(path, owner.uid, owner.gid);
  if (!statSync(path).isDirectory()) return;
  for (const entry of readdirSync(path)) {
    if (skip.includes(entry)) continue;
    const child = join(path, entry);
    const stat = statSync(child, { throwIfNoEntry: false });
    if (!stat) continue;
    if (stat.isDirectory()) chownTree(child, owner);
    else chownSync(child, owner.uid, owner.gid);
  }
}

/** Komponente ins Repo schreiben (Originaldateien + Manifest). */
function writeRepoComponent(config: PipelineConfig, component: JobComponent): void {
  if (!/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(component.slug)) throw new StepError("prepare", `Ungültiger Slug ${component.slug}`);
  if (existsSync(join(config.pristine, "components", component.slug))) {
    throw new StepError("prepare", `"${component.slug}" ist eine mitgelieferte Komponente und kann nicht ersetzt werden.`);
  }
  const { files } = normalizeSources(component.files);
  const dir = join(config.repo, "components", component.slug);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, "src"), { recursive: true });
  for (const file of files) {
    const target = join(dir, "src", file.path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, file.data);
  }
  const manifest = { ...component.manifest, slug: component.slug };
  writeFileSync(join(dir, "component.manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
}

/** Hochgeladene Komponente aus dem Repo entfernen (mitgelieferte nie). */
function removeRepoComponent(config: PipelineConfig, slug: string): void {
  if (!/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(slug)) throw new StepError("prepare", `Ungültiger Slug ${slug}`);
  if (existsSync(join(config.pristine, "components", slug))) {
    throw new StepError("prepare", `"${slug}" ist eine mitgelieferte Komponente und kann nicht entfernt werden.`);
  }
  const dir = join(config.repo, "components", slug);
  if (!existsSync(dir)) throw new StepError("prepare", `Die Komponente "${slug}" ist nicht (mehr) vorhanden.`);
  rmSync(dir, { recursive: true, force: true });
}

/** Repo-Komponenten prüfen und (mit "use client"-Ergänzung) in den Workspace kopieren. */
async function stageComponents(config: PipelineConfig, slugs: string[], allowlist: Allowlist = config.allowlist): Promise<void> {
  const problems: string[] = [];
  for (const slug of slugs) {
    const src = join(config.repo, "components", slug, "src");
    const files = listFiles(src).map((path) => ({ path, data: readFileSync(join(src, path)) }));
    const manifestPath = join(config.repo, "components", slug, "component.manifest.json");
    const block = (JSON.parse(readFileSync(manifestPath, "utf8")) as { block?: { root: string; dir: string } }).block;
    const result = await runChecks(files, { allow: allowlist, nextApp: join(config.workspace, "wp-next-app"), editorRoots: block ? new Map([[block.dir, block.root]]) : undefined });
    for (const v of result.violations) problems.push(`${slug}/${v.file}${v.line ? `:${v.line}` : ""}: ${v.message}`);
    const target = join(config.workspace, "components", slug);
    mkdirSync(join(target, "src"), { recursive: true });
    cpSync(manifestPath, join(target, "component.manifest.json"));
    // "use client" nur für Next-Code; Editor-Code bleibt byte-genau wie hochgeladen.
    const isEditor = (path: string) => block !== undefined && (path === block.root || path.startsWith(block.root + "/"));
    for (const file of files.map((f) => (isEditor(f.path) ? f : ensureUseClient(f)))) {
      const out = join(target, "src", file.path);
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, file.data);
    }
    if (config.buildUser) chownTree(target, config.buildUser);
  }
  if (problems.length) throw new StepError("checks", `Die Prüfung des Komponenten-Codes ist fehlgeschlagen:\n${problems.slice(0, 20).join("\n")}`);
}

function listFiles(dir: string, base = ""): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .sort()
    .flatMap((entry) => {
      const rel = base ? `${base}/${entry}` : entry;
      return statSync(join(dir, entry)).isDirectory() ? listFiles(join(dir, entry), rel) : [rel];
    });
}

// ---------------------------------------------------------------------------
// Build-Schritte

async function step(hooks: PipelineHooks, name: string, message: string, command: string, args: string[], options: Parameters<typeof run>[2]): Promise<string> {
  await hooks.progress(name, message);
  const result = await run(command, args, options);
  if (result.code !== 0) {
    throw new StepError(name, result.timedOut ? `${message}: Zeitlimit überschritten` : `${message} fehlgeschlagen`, tail(result.output, 60));
  }
  return result.output;
}

/** Abhängigkeiten aus index.asset.php lesen (als Text, nie ausführen). */
export function parseAssetFile(content: string): { dependencies: string[]; version: string | null } {
  const deps = /'dependencies'\s*=>\s*array\(([^)]*)\)/.exec(content)?.[1] ?? "";
  const dependencies = [...deps.matchAll(/'([a-z0-9-]+)'/g)].map((m) => m[1]!);
  const version = /'version'\s*=>\s*'([A-Za-z0-9._-]+)'/.exec(content)?.[1] ?? null;
  return { dependencies, version };
}

function assembleWpRelease(config: PipelineConfig, rid: string, buildOut: string, slugs: string[]): string {
  const registryPath = join(config.workspace, "nextpress_gb_element_plugin/generated/registry.json");
  const registry = JSON.parse(readFileSync(registryPath, "utf8"));
  const tmp = join(config.generatedDir, "releases", `.${rid}.tmp`);
  rmSync(tmp, { recursive: true, force: true });
  const components = [];
  for (const entry of registry.components as Record<string, unknown>[]) {
    const slug = String(entry.slug);
    if (!slugs.includes(slug)) continue;
    const from = join(buildOut, slug);
    // blockDir: "build/generated/<slug>" oder bei eigenem Block-Code "build/generated/<slug>/<ordner>"
    const blockSub = String(entry.blockDir ?? `build/generated/${slug}`).replace(/^build\/generated\//, "");
    if (!/^[a-z0-9-]+(\/[A-Za-z0-9_.-]+)*$/.test(blockSub) || blockSub.split("/").includes("..") || !(blockSub === slug || blockSub.startsWith(slug + "/"))) {
      throw new StepError("blocks", `Ungültiger blockDir für ${slug}.`);
    }
    if (!existsSync(join(buildOut, blockSub, "block.json"))) throw new StepError("blocks", `Block-Build für ${slug} fehlt.`);
    const to = join(tmp, "build/generated", slug);
    mkdirSync(to, { recursive: true });
    let asset = { dependencies: [] as string[], version: null as string | null };
    for (const file of listFiles(from)) {
      if (file.endsWith(".asset.php")) {
        if (file === `${blockSub.slice(slug.length + 1) ? blockSub.slice(slug.length + 1) + "/" : ""}index.asset.php`) {
          asset = parseAssetFile(readFileSync(join(from, file), "utf8"));
        }
        continue; // nie PHP ins Volume
      }
      if (!/\.(js|css|json|svg|png|jpe?g|webp|gif|woff2|map)$/i.test(file)) continue;
      mkdirSync(dirname(join(to, file)), { recursive: true });
      cpSync(join(from, file), join(to, file));
    }
    components.push({ ...entry, assets: { editorScript: asset } });
  }
  mkdirSync(tmp, { recursive: true });
  writeFileSync(join(tmp, "registry.json"), JSON.stringify({ registryVersion: 1, generatedBy: "vibe-builder", release: rid, components }, null, 2) + "\n");
  const final = join(config.generatedDir, "releases", rid);
  renameSync(tmp, final);
  return final;
}

function assembleNextRelease(config: PipelineConfig, rid: string): void {
  const app = join(config.workspace, "wp-next-app");
  const tmp = join(config.releasesDir, "releases", `.${rid}.tmp`);
  rmSync(tmp, { recursive: true, force: true });
  cpSync(join(app, ".next/standalone"), tmp, { recursive: true, verbatimSymlinks: true });
  cpSync(join(app, ".next/static"), join(tmp, ".next/static"), { recursive: true });
  cpSync(join(app, "public"), join(tmp, "public"), { recursive: true });
  cpSync(join(app, ".next/BUILD_ID"), join(tmp, ".next/BUILD_ID"));
  if (!existsSync(join(tmp, "server.js"))) throw new StepError("next", "Standalone-Build ohne server.js.");
  if (config.releaseOwner) chownTree(tmp, config.releaseOwner);
  renameSync(tmp, join(config.releasesDir, "releases", rid));
}

async function smokeTest(config: PipelineConfig, rid: string): Promise<void> {
  try {
    const response = await fetch(`${config.nextUrl}/api/health/`, { signal: AbortSignal.timeout(15_000) });
    const data = (await response.json()) as { release?: string };
    if (data.release !== rid) throw new Error(`aktives Release ist ${data.release ?? "unbekannt"}`);
  } catch (error) {
    throw new StepError("verify", `Smoke-Test Next.js fehlgeschlagen: ${(error as Error).message}`);
  }
}

// ---------------------------------------------------------------------------
// Jobs

export async function runJob(config: PipelineConfig, hooks: PipelineHooks, job: Job): Promise<JobResult> {
  if (job.kind === "rollback") return rollback(config, hooks, job);
  return deploy(config, hooks, job);
}

async function deploy(config: PipelineConfig, hooks: PipelineHooks, job: Job): Promise<JobResult> {
  const rid = `r${job.id}-${Date.now().toString(36)}`;
  const previousWp = wpCurrent(config);
  const previousNext = nextCurrent(config);
  let nextSwitched = false;
  let wpSwitched = false;
  let staged = false;
  try {
    await hooks.progress("prepare", "Arbeitsbereich vorbereiten");
    await ensureRepo(config);
    await gitReset(config);
    resetWorkspace(config);
    for (const component of job.components ?? []) writeRepoComponent(config, component);
    for (const slug of job.remove ?? []) removeRepoComponent(config, slug);
    const slugs = repoSlugs(config);
    if (slugs.length === 0 && job.kind === "rebuild") {
      await hooks.progress("done", "Keine hochgeladenen Komponenten, nichts neu zu bauen");
      return { status: "succeeded", wpRelease: previousWp, nextRelease: previousNext, previousWp, previousNext, gitSha: null };
    }

    const packages = normalizePackages(job.packages);
    try {
      await ensurePackages(config.workspace, packages, (message) => hooks.progress("packages", message));
    } catch (error) {
      throw new StepError("packages", "Freigegebene npm-Pakete konnten nicht installiert werden", (error as Error).message);
    }

    await hooks.progress("checks", "Code prüfen (Importe, verbotene APIs)");
    await stageComponents(config, slugs, withPackages(config.allowlist, packages));

    const sandbox = { sandboxed: true };
    await step(hooks, "generate", "Generator ausführen", process.execPath, ["tools/nextpress-gen/src/cli.ts", "--root", config.workspace], { cwd: config.workspace, timeoutMs: 120_000, ...sandbox });

    const buildOut = join(config.workspace, "nextpress_gb_element_plugin", ".release-build");
    await step(hooks, "blocks", "Editor-Blöcke bauen", process.execPath, ["node_modules/@wordpress/scripts/bin/wp-scripts.js", "build", "--webpack-src-dir=src/generated", `--output-path=${buildOut}`], {
      cwd: join(config.workspace, "nextpress_gb_element_plugin"),
      env: { NODE_ENV: "production" },
      timeoutMs: 300_000,
      ...sandbox,
    });
    assembleWpRelease(config, rid, buildOut, slugs);

    await hooks.progress("schema", "GraphQL-Schema vorbereiten (neue Felder)");
    setPointer(config, "staged", rid);
    staged = true;
    await hooks.flushSchema();

    await step(hooks, "next", "Next.js bauen (dauert einige Minuten)", "npm", ["run", "build"], {
      cwd: join(config.workspace, "wp-next-app"),
      env: { ...config.buildEnv, ...(job.buildEnv ?? {}), NODE_ENV: "production" },
      timeoutMs: 900_000,
      ...sandbox,
    });
    assembleNextRelease(config, rid);

    await hooks.progress("switch", "Neue Version von Next.js starten und prüfen");
    await switchNext(config, rid, `job-${job.id}`);
    nextSwitched = true;

    await hooks.progress("activate", "Blöcke im Editor aktivieren");
    setPointer(config, "current", rid);
    wpSwitched = true;
    setPointer(config, "staged", null);
    staged = false;
    await hooks.flushSchema();
    const missing = await hooks.verifyBlocks(slugs);
    if (missing.length) throw new StepError("verify", `Blöcke nicht registriert: ${missing.join(", ")}`);
    await smokeTest(config, rid);

    await hooks.progress("commit", "Version im Komponenten-Repo festhalten");
    const author = job.author ?? { name: "vibe-builder", email: "vibe-builder@localhost" };
    const message = (job.message || `Komponenten-Deploy #${job.id}`).slice(0, 500);
    const gitBase = await git(config, ["rev-parse", "HEAD"]);
    const commit = async (who: { name: string; email: string }, text: string) => {
      await git(config, ["add", "-A"]);
      if (!(await git(config, ["status", "--porcelain"]))) return;
      await git(config, ["-c", `user.name=${who.name.replace(/[<>\n]/g, "")}`, "-c", `user.email=${who.email.replace(/[<>\s]/g, "")}`, "commit", "-q", "-m", text]);
    };
    const adapted = (job.components ?? []).filter((component) => component.baseFiles?.length);
    if (adapted.length) {
      // M7: erst der unveränderte Upload, dann die AI-Anpassungen als eigener Commit.
      for (const component of adapted) writeRepoComponent(config, { ...component, files: component.baseFiles! });
      await commit(author, `Upload: ${adapted.map((c) => c.slug).join(", ")} (unverändert)\n\n${message}\nJob ${job.id}, Release ${rid}`);
      for (const component of adapted) writeRepoComponent(config, component);
      const lines = adapted.flatMap((component) => (component.changes ?? []).map((c) => `- ${component.slug}/${c.path}: ${c.action}${c.from ? ` (von ${c.from})` : ""}${c.reason ? `: ${c.reason}` : ""}`.replace(/\n/g, " ").slice(0, 300)));
      await commit({ name: "Vibe-Coder AI", email: "vibe-coder-ai@localhost" }, `AI-Anpassungen: ${adapted.map((c) => c.slug).join(", ")}\n\nIm Auftrag von ${author.name}.\n${lines.slice(0, 200).join("\n")}\n\nJob ${job.id}, Release ${rid}`);
    } else {
      await commit(author, `${message}\n\nJob ${job.id}, Release ${rid}`);
    }
    const gitSha = await git(config, ["rev-parse", "HEAD"]);

    pruneDir(join(config.generatedDir, "releases"), [rid, previousWp], config.keepReleases ?? 5);
    await hooks.progress("done", "Fertig");
    return { status: "succeeded", wpRelease: rid, nextRelease: rid, previousWp, previousNext, gitSha, gitBase };
  } catch (error) {
    const failure = error instanceof StepError ? error : new StepError("intern", (error as Error).message);
    const restored: string[] = [];
    try {
      if (wpSwitched) {
        setPointer(config, "current", previousWp);
        restored.push("Editor-Blöcke");
      }
      if (staged || wpSwitched) {
        setPointer(config, "staged", null);
        await hooks.flushSchema().catch(() => undefined);
      }
      if (nextSwitched && previousNext) {
        await switchNext(config, previousNext, `job-${job.id}-restore`);
        restored.push("Next.js");
      }
    } catch (restoreError) {
      failure.message += ` Zurücksetzen fehlgeschlagen: ${(restoreError as Error).message}`;
    }
    await gitReset(config);
    rmSync(join(config.generatedDir, "releases", rid), { recursive: true, force: true });
    if (!nextSwitched) rmSync(join(config.releasesDir, "releases", rid), { recursive: true, force: true });
    await hooks.progress("failed", failure.message, failure.log).catch(() => undefined);
    return {
      status: nextSwitched || wpSwitched ? "rolled_back" : "failed",
      error: `${failure.step}: ${failure.message}${restored.length ? ` (zurückgesetzt: ${restored.join(", ")})` : ""}${failure.log ? `\n\n${failure.log}` : ""}`,
      previousWp,
      previousNext,
    };
  }
}

async function rollback(config: PipelineConfig, hooks: PipelineHooks, job: Job): Promise<JobResult> {
  const target = job.rollback;
  if (!target) return { status: "failed", error: "Rollback ohne Ziel." };
  const previousWp = wpCurrent(config);
  const previousNext = nextCurrent(config);
  try {
    await ensureRepo(config);
    if (target.nextRelease && target.nextRelease !== previousNext) {
      if (!existsSync(join(config.releasesDir, "releases", target.nextRelease, "server.js"))) {
        throw new StepError("switch", `Das frühere Next-Release ${target.nextRelease} existiert nicht mehr (nur die letzten Releases werden aufbewahrt).`);
      }
      await hooks.progress("switch", "Frühere Version von Next.js starten");
      await switchNext(config, target.nextRelease, `job-${job.id}`);
    }
    await hooks.progress("activate", "Frühere Editor-Blöcke aktivieren");
    if (target.wpRelease && !existsSync(join(config.generatedDir, "releases", target.wpRelease))) {
      throw new StepError("activate", `Das frühere Block-Release ${target.wpRelease} existiert nicht mehr.`);
    }
    setPointer(config, "current", target.wpRelease);
    await hooks.flushSchema();
    let gitSha: string | null = null;
    if (target.revertSha && /^[0-9a-f]{7,40}$/.test(target.revertSha)) {
      await hooks.progress("commit", "Rücknahme im Komponenten-Repo festhalten");
      await gitReset(config);
      const range = target.revertBase && /^[0-9a-f]{7,40}$/.test(target.revertBase) && target.revertBase !== target.revertSha;
      // Alle Commits des Deploys (Upload + AI-Anpassungen) in einem Rücknahme-Commit.
      const args = range ? ["revert", "--no-commit", `${target.revertBase}..${target.revertSha}`] : ["revert", "--no-commit", target.revertSha];
      await git(config, args).catch(async (error) => {
        await git(config, ["revert", "--abort"]).catch(() => undefined);
        throw error;
      });
      await git(config, ["-c", "user.name=vibe-builder", "-c", "user.email=vibe-builder@localhost", "commit", "-q", "--allow-empty", "-m", `Rücknahme von ${range ? `${target.revertBase!.slice(0, 8)}..` : ""}${target.revertSha.slice(0, 8)}\n\nJob ${job.id}`]);
      gitSha = await git(config, ["rev-parse", "HEAD"]);
    }
    await hooks.progress("done", "Zurückgesetzt");
    return { status: "succeeded", wpRelease: target.wpRelease, nextRelease: target.nextRelease ?? previousNext, previousWp, previousNext, gitSha };
  } catch (error) {
    const failure = error instanceof StepError ? error : new StepError("intern", (error as Error).message);
    // Halber Rollback: WP-Zeiger wieder auf den Stand vor dem Job
    if (wpCurrent(config) !== previousWp) setPointer(config, "current", previousWp);
    if (nextCurrent(config) !== previousNext && previousNext) await switchNext(config, previousNext, `job-${job.id}-restore`).catch(() => undefined);
    await hooks.flushSchema().catch(() => undefined);
    await hooks.progress("failed", failure.message, failure.log).catch(() => undefined);
    return { status: "failed", error: `${failure.step}: ${failure.message}`, previousWp, previousNext };
  }
}
