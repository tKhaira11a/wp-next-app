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
 * vibe-builder: interner Dienst ohne veröffentlichte Ports.
 *  - POST /analyze  (HMAC, WP → Builder): Quellen prüfen, Einstiegskomponente, Props, Manifest-Entwurf
 *  - POST /validate (HMAC, WP → Builder): Manifest + Quellen per Generator-Probelauf prüfen
 *  - GET  /status   (HMAC): aktive Releases, laufender Job
 *  - GET  /health
 * Jobs holt der Builder selbst bei WordPress ab (Polling, HMAC Builder → WP), immer einer zur Zeit.
 */

import http from "node:http";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { analyze, type Allowlist } from "./analyze.ts";
import { buildUser } from "./exec.ts";
import { HmacVerifier } from "./hmac.ts";
import { draftManifest } from "./manifest-draft.ts";
import { checkPackage, normalizePackages, withPackages } from "./packages.ts";
import { ensureRepo, nextCurrent, repoSlugs, runJob, wpCurrent, type Job, type JobResult, type PipelineConfig } from "./pipeline.ts";
import { normalizeSources, SourceError, type SourceFile } from "./sources.ts";
import { WpClient } from "./wp-client.ts";

const env = process.env;
const log = (level: string, msg: string, data: Record<string, unknown> = {}) =>
  process.stdout.write(JSON.stringify({ time: new Date().toISOString(), level, msg, ...data }) + "\n");

const secret = env.VIBE_BUILDER_SECRET ?? "";
const workspace = env.WORKSPACE ?? "/workspace";
const pristine = env.PRISTINE ?? "/opt/pristine";

function loadAllowlist(): Allowlist {
  const data = JSON.parse(readFileSync(join(pristine, "docs/vibe-coder/npm-allowlist.json"), "utf8"));
  // Nur freigegebene Pakete, die in wp-next-app tatsächlich installiert sind (M4: kein npm install).
  const pkg = JSON.parse(readFileSync(join(pristine, "wp-next-app/package.json"), "utf8"));
  const installed = new Set(Object.keys({ ...pkg.dependencies }));
  const packages = (data.packages as string[]).filter((name) => installed.has(name) || installed.has(name.split("/")[0]!) || ["next/image", "next/link"].includes(name));
  return { packages, localPrefixes: data.localPrefixes };
}

const releaseUid = Number(env.RELEASE_UID ?? 1001);
const config: PipelineConfig = {
  workspace,
  pristine,
  repo: env.REPO_DIR ?? "/data/repo",
  generatedDir: env.GENERATED_DIR ?? "/generated",
  releasesDir: env.RELEASES_DIR ?? "/releases",
  nextUrl: env.NEXT_INTERNAL_URL ?? "http://wp-next-nextjs:3000",
  buildEnv: Object.fromEntries(
    ["NEXT_PUBLIC_BASE_URL", "NEXT_PUBLIC_WORDPRESS_API_URL", "NEXT_PUBLIC_WORDPRESS_API_HOSTNAME", "NEXT_IMAGE_REMOTE_HOSTS", "CSP_FRAME_ANCESTORS"]
      .filter((key) => env[key] !== undefined)
      .map((key) => [key, env[key]!]),
  ),
  allowlist: { packages: [], localPrefixes: [] },
  releaseOwner: process.getuid?.() === 0 ? { uid: releaseUid, gid: Number(env.RELEASE_GID ?? releaseUid) } : null,
  buildUser: buildUser(),
  keepReleases: Number(env.KEEP_RELEASES ?? 5),
};

let busy: { jobId: number; step: string; startedAt: string } | null = null;

// ---------------------------------------------------------------------------
// Validierung per Generator-Probelauf

type GeneratorModules = {
  loadManifests: (root: string, componentsDir?: string) => unknown[];
  generate: (loaded: unknown[]) => Map<string, string | Buffer>;
  ManifestError: new (...args: unknown[]) => Error;
};
let generator: GeneratorModules | null = null;
async function loadGenerator(): Promise<GeneratorModules> {
  if (!generator) {
    // Aus der unveränderten Kopie: /workspace wird erst von Jobs befüllt (und dabei neu aufgebaut).
    const manifest = await import(join(pristine, "tools/nextpress-gen/src/manifest.ts"));
    const generate = await import(join(pristine, "tools/nextpress-gen/src/generate.ts"));
    generator = { loadManifests: manifest.loadManifests, ManifestError: manifest.ManifestError, generate: generate.generate };
  }
  return generator;
}

/** Allowlist für eine Anfrage: Basisliste plus die von WP mitgeschickten freigegebenen Pakete. */
function allowFor(packages: unknown): Allowlist {
  return withPackages(config.allowlist, normalizePackages(packages));
}

/** Importierte npm-Pakete je hochgeladener Komponente (für die Prüfung vor dem Entziehen einer Freigabe). */
function repoImports(): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const slug of repoSlugs(config)) {
    const src = join(config.repo, "components", slug, "src");
    const files = listFiles(src).map((path) => ({ path, data: readFileSync(join(src, path)) }));
    out[slug] = analyze(files, config.allowlist).imports.packages;
  }
  return out;
}

function listFiles(dir: string, base = ""): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const rel = base ? `${base}/${entry.name}` : entry.name;
    return entry.isDirectory() ? listFiles(join(dir, entry.name), rel) : [rel];
  });
}

async function validate(slug: string, manifest: Record<string, unknown>, files: SourceFile[], allow: Allowlist = config.allowlist) {
  const { files: normalized } = normalizeSources(files);
  const analysis = analyze(normalized, allow);
  const tmp = mkdtempSync(join(tmpdir(), "npvc-validate-"));
  try {
    const components = join(tmp, "components");
    cpSync(join(pristine, "components"), components, { recursive: true });
    const repoComponents = join(config.repo, "components");
    if (existsSync(repoComponents)) {
      for (const existing of readdirSync(repoComponents)) {
        if (existing !== slug) cpSync(join(repoComponents, existing), join(components, existing), { recursive: true });
      }
    }
    const dir = join(components, slug);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, "component.manifest.json"), JSON.stringify({ ...manifest, slug }, null, 2));
    for (const file of normalized) {
      mkdirSync(dirname(join(dir, "src", file.path)), { recursive: true });
      writeFileSync(join(dir, "src", file.path), file.data);
    }
    const gen = await loadGenerator();
    try {
      const output = gen.generate(gen.loadManifests(pristine, components));
      const registry = JSON.parse(String(output.get("nextpress_gb_element_plugin/generated/registry.json")));
      const entry = (registry.components as { slug: string }[]).find((component) => component.slug === slug) ?? null;
      return { ok: analysis.ok, errors: analysis.violations.map((v) => `${v.file}${v.line ? `:${v.line}` : ""}: ${v.message}`), analysis, registryEntry: entry };
    } catch (error) {
      const message = (error as Error).message;
      return { ok: false, errors: [...analysis.violations.map((v) => `${v.file}: ${v.message}`), ...message.split("\n").filter(Boolean)], analysis, registryEntry: null };
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// HTTP

const verifier = secret.length >= 32 ? new HmacVerifier(secret) : null;
const MAX_BODY = 12 * 1024 * 1024;

function send(res: http.ServerResponse, status: number, data: unknown) {
  const body = JSON.stringify(data);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(body) });
  res.end(body);
}

async function readBody(req: http.IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new Error("payload_too_large");
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

const server = http.createServer(async (req, res) => {
  const url = req.url ?? "/";
  try {
    if (req.method === "GET" && url === "/health") return send(res, 200, { ok: true });
    const body = await readBody(req);
    if (!verifier) return send(res, 503, { error: "not_configured" });
    const check = verifier.verify(req.headers, req.method ?? "GET", url, body);
    if (!check.ok) return send(res, 401, { error: "unauthorized", reason: check.reason });
    const payload = body.length ? JSON.parse(body.toString("utf8")) : {};

    if (req.method === "POST" && url === "/analyze") {
      const { files, ignored } = normalizeSources(payload.files);
      const allow = allowFor(payload.packages);
      const analysis = analyze(files, allow, typeof payload.entry === "string" ? payload.entry : undefined);
      const draft = analysis.entry ? draftManifest(analysis.entry, { slug: typeof payload.slug === "string" ? payload.slug : undefined }) : null;
      return send(res, 200, { files: files.map((f) => ({ path: f.path, bytes: f.data.length })), ignored, analysis, draftManifest: draft, allowedPackages: allow.packages });
    }
    if (req.method === "POST" && url === "/validate") {
      if (typeof payload.slug !== "string" || !payload.manifest || typeof payload.manifest !== "object") return send(res, 400, { error: "bad_request" });
      return send(res, 200, await validate(payload.slug, payload.manifest, payload.files, allowFor(payload.packages)));
    }
    if (req.method === "POST" && url === "/packages/check") {
      // node_modules liegen nur im Workspace (pristine enthält keine).
      return send(res, 200, await checkPackage(join(workspace, "wp-next-app"), { name: payload.name, version: payload.version }, config.allowlist.packages));
    }
    if (req.method === "GET" && url === "/status") {
      return send(res, 200, { busy, wpRelease: wpCurrent(config), nextRelease: nextCurrent(config), components: repoSlugs(config), imports: repoImports(), basePackages: config.allowlist.packages });
    }
    return send(res, 404, { error: "not_found" });
  } catch (error) {
    if (error instanceof SourceError) return send(res, 422, { error: "invalid_sources", message: error.message });
    if ((error as Error).message === "payload_too_large") return send(res, 413, { error: "payload_too_large" });
    log("error", "Anfrage fehlgeschlagen", { url, error: (error as Error).message });
    return send(res, 500, { error: "internal" });
  }
});

// ---------------------------------------------------------------------------
// Job-Polling

async function poll(wp: WpClient): Promise<void> {
  if (busy) return;
  let job: Job | null = null;
  try {
    const claim = await wp.call<{ job: Job | null }>("POST", "/nextpress-vibe/v1/internal/builder/claim", { builder: "vibe-builder" });
    job = claim?.job ?? null;
  } catch (error) {
    log("warn", "Job-Abfrage fehlgeschlagen", { error: (error as Error).message });
    return;
  }
  if (!job) return;
  busy = { jobId: job.id, step: "start", startedAt: new Date().toISOString() };
  log("info", "Job gestartet", { job: job.id, kind: job.kind });
  const route = (suffix: string) => `/nextpress-vibe/v1/internal/builder/jobs/${job!.id}/${suffix}`;
  let result: JobResult;
  try {
    result = await runJob(config, {
      progress: async (step, message, logText) => {
        busy!.step = step;
        log("info", "Schritt", { job: job!.id, step, message });
        await wp.call("POST", route("progress"), { step, message, log: logText ?? null }).catch(() => undefined);
      },
      flushSchema: async () => {
        await wp.call("POST", route("schema"), {});
      },
      verifyBlocks: async (slugs) => {
        const data = await wp.call<{ missing: string[] }>("POST", route("verify"), { slugs });
        return data?.missing ?? slugs;
      },
    }, job);
  } catch (error) {
    result = { status: "failed", error: `intern: ${(error as Error).message}` };
  }
  log(result.status === "succeeded" ? "info" : "warn", "Job beendet", { job: job.id, status: result.status });
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      await wp.call("POST", route("finish"), result);
      break;
    } catch (error) {
      log("warn", "Ergebnis konnte nicht gemeldet werden", { job: job.id, error: (error as Error).message });
      await new Promise((resolve) => setTimeout(resolve, 3000 * (attempt + 1)));
    }
  }
  busy = null;
}

/** Nach einem Image-Update startet Next mit dem Basis-Release: hochgeladene Komponenten neu bauen lassen. */
async function checkRebuild(wp: WpClient): Promise<void> {
  if (busy || repoSlugs(config).length === 0) return;
  const current = nextCurrent(config);
  if (!current || !current.startsWith("base-")) return;
  try {
    await wp.call("POST", "/nextpress-vibe/v1/internal/builder/rebuild-request", { reason: "base_release", nextRelease: current });
    log("info", "Neuaufbau angefordert (Next läuft mit dem Basis-Release)");
  } catch (error) {
    log("warn", "Neuaufbau konnte nicht angefordert werden", { error: (error as Error).message });
  }
}

async function main() {
  if (!verifier) log("error", "VIBE_BUILDER_SECRET fehlt oder ist zu kurz; Builder bleibt inaktiv");
  config.allowlist = loadAllowlist();
  await ensureRepo(config).catch((error) => log("error", "Komponenten-Repo nicht verfügbar", { error: (error as Error).message }));
  const port = Number(env.PORT ?? 7080);
  server.listen(port, () => log("info", "vibe-builder lauscht", { port, sandbox: Boolean(config.buildUser), workspace }));
  if (!verifier) return;
  const wp = new WpClient(env.WP_URL ?? "http://wp-next-wordpress", secret);
  const interval = Number(env.POLL_INTERVAL_MS ?? 5000);
  let lastRebuildCheck = 0;
  const tick = async () => {
    await poll(wp);
    if (Date.now() - lastRebuildCheck > 60_000) {
      lastRebuildCheck = Date.now();
      await checkRebuild(wp);
    }
    setTimeout(tick, interval);
  };
  setTimeout(tick, 3000);
}

const shutdown = () => {
  server.close();
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

if (import.meta.url === `file://${process.argv[1]}`) void main();

export { config, validate };
