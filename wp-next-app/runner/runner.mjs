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
 * Release-Runner für Next.js (ADR-4).
 *
 * Hält auf PORT einen Reverse-Proxy und startet das aktive Release (Next-Standalone,
 * releases/<id>/server.js) als Kindprozess auf einem internen Port. Ein neues Release wird
 * über RELEASES_DIR/pending.json angefordert ({ "id": "...", "requestId": "..." }): Der Runner
 * startet es auf dem freien Port, prüft Healthcheck und Probe-Seite, schaltet den Proxy um und
 * beendet den alten Prozess nach einer Schonfrist. Schlägt die Prüfung fehl, bleibt das alte
 * Release aktiv. Ergebnis steht in status.json, das aktive Release in current.json.
 *
 * Beim ersten Start (oder nach einem Image-Update) wird der im Image gebaute Standalone-Build
 * als Release "base-<BUILD_ID>" ins Volume kopiert.
 */

import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, watch, writeFileSync } from "node:fs";
import http from "node:http";
import { join } from "node:path";

export const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

const config = {
  port: Number(process.env.PORT ?? 3000),
  releasesDir: process.env.RELEASES_DIR ?? "/releases",
  baseDir: process.env.BASE_RELEASE_DIR ?? "/app/base-release",
  childPorts: (process.env.CHILD_PORTS ?? "3101,3102").split(",").map(Number),
  healthPath: process.env.HEALTH_PATH ?? "/api/health/",
  probePath: process.env.PROBE_PATH ?? "/",
  startTimeoutMs: Number(process.env.START_TIMEOUT_MS ?? 90_000),
  drainMs: Number(process.env.DRAIN_MS ?? 10_000),
  keep: Number(process.env.KEEP_RELEASES ?? 5),
};

const log = (...args) => console.log(new Date().toISOString(), "[runner]", ...args);

/** @type {{ id: string, port: number, proc: import("node:child_process").ChildProcess } | null} */
let active = null;
let switching = false;
/** Prozesse je Port (auch auslaufende), damit ein Port erst nach deren Ende neu belegt wird. */
const byPort = new Map();
let stopping = false;

// ---------------------------------------------------------------------------
// Dateien im Volume

const file = (name) => join(config.releasesDir, name);

export function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

/** Atomar schreiben (tmp + rename), damit Leser nie eine halbe Datei sehen. */
export function writeJson(path, data) {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n");
  renameSync(tmp, path);
}

export function releaseDir(id) {
  return join(config.releasesDir, "releases", id);
}

export function isRelease(id) {
  return typeof id === "string" && ID_PATTERN.test(id) && existsSync(join(releaseDir(id), "server.js"));
}

function writeStatus(patch) {
  const current = readJson(file("status.json")) ?? {};
  writeJson(file("status.json"), { ...current, ...patch, at: new Date().toISOString() });
}

/** Kopiert den Build aus dem Image als Release ins Volume (einmal pro BUILD_ID). */
export function installBase() {
  const buildId = readFileSync(join(config.baseDir, ".next", "BUILD_ID"), "utf8").trim().toLowerCase().replace(/[^a-z0-9-]/g, "");
  const id = `base-${buildId}`.slice(0, 64);
  if (!isRelease(id)) {
    const tmp = join(config.releasesDir, "releases", `.${id}.tmp`);
    rmSync(tmp, { recursive: true, force: true });
    cpSync(config.baseDir, tmp, { recursive: true });
    renameSync(tmp, releaseDir(id));
    log("Basis-Release installiert:", id);
  }
  const previousBase = readJson(file("base.json"))?.id ?? null;
  writeJson(file("base.json"), { id, installedAt: new Date().toISOString() });
  return { id, changed: previousBase !== null && previousBase !== id, first: previousBase === null };
}

/** Alte Releases löschen: behalten werden aktives, vorheriges, Basis und die neuesten N. */
export function prune(protectedIds) {
  const dir = join(config.releasesDir, "releases");
  const ids = readdirSync(dir).filter((name) => ID_PATTERN.test(name));
  const byAge = ids
    .map((id) => ({ id, mtime: statSync(join(dir, id)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime)
    .map((entry) => entry.id);
  const keep = new Set([...protectedIds.filter(Boolean), ...byAge.slice(0, config.keep)]);
  for (const id of ids) {
    if (!keep.has(id)) {
      rmSync(join(dir, id), { recursive: true, force: true });
      log("Altes Release entfernt:", id);
    }
  }
}

// ---------------------------------------------------------------------------
// Kindprozesse

function startChild(id, port) {
  const dir = releaseDir(id);
  const proc = spawn(process.execPath, [join(dir, "server.js")], {
    cwd: dir,
    env: { ...process.env, PORT: String(port), HOSTNAME: "127.0.0.1", NEXTPRESS_RELEASE_ID: id, NODE_ENV: "production" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const prefix = `[${id}]`;
  proc.stdout.on("data", (chunk) => process.stdout.write(`${prefix} ${chunk}`));
  proc.stderr.on("data", (chunk) => process.stderr.write(`${prefix} ${chunk}`));
  return proc;
}

function stopChild(proc, graceMs = 10_000) {
  if (!proc || proc.exitCode !== null) return;
  proc.kill("SIGTERM");
  const timer = setTimeout(() => proc.exitCode === null && proc.kill("SIGKILL"), graceMs);
  timer.unref();
}

function get(port, path, timeoutMs = 10_000) {
  return new Promise((resolve) => {
    const req = http.get({ host: "127.0.0.1", port, path, timeout: timeoutMs, headers: { "user-agent": "nextpress-release-runner" } }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => body.length < 4096 && (body += chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve({ status: 0, body: "" }));
  });
}

/** Healthcheck-Antwort gehört zu diesem Release (Next liefert { release }). */
export function healthMatches(body, id) {
  try {
    const data = JSON.parse(body);
    return !data || typeof data !== "object" || !("release" in data) || data.release === id;
  } catch {
    return true;
  }
}

function waitForExit(proc, timeoutMs) {
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      proc.kill("SIGKILL");
      resolve();
    }, timeoutMs);
    proc.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/** Wartet auf Healthcheck 200 und prüft danach die Probe-Seite (kein 5xx). */
async function checkRelease(id, port, proc) {
  const deadline = Date.now() + config.startTimeoutMs;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) return `Prozess beendet (Code ${proc.exitCode})`;
    const health = await get(port, config.healthPath, 3_000);
    if (health.status === 200 && healthMatches(health.body, id)) {
      if (!config.probePath) return null;
      const { status } = await get(port, config.probePath, 30_000);
      if (proc.exitCode !== null) return `Prozess beendet (Code ${proc.exitCode})`;
      return status > 0 && status < 500 ? null : `Probe ${config.probePath} lieferte ${status || "keine Antwort"}`;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return `Healthcheck ${config.healthPath} nicht erreichbar nach ${config.startTimeoutMs / 1000}s`;
}

/** Startet ein Release, prüft es und schaltet bei Erfolg um. Gibt null oder den Fehler zurück. */
async function activate(id) {
  const port = active && active.port === config.childPorts[0] ? config.childPorts[1] : config.childPorts[0];
  // Ein noch auslaufender Prozess auf diesem Port muss zuerst weg, sonst antwortet er auf den Check.
  const previous = byPort.get(port);
  if (previous && previous.exitCode === null) {
    previous.kill("SIGTERM");
    await waitForExit(previous, 5_000);
  }
  log("Starte Release", id, "auf Port", port);
  const proc = startChild(id, port);
  byPort.set(port, proc);
  const error = await checkRelease(id, port, proc);
  if (error) {
    stopChild(proc, 2_000);
    return error;
  }
  const old = active;
  active = { id, port, proc };
  proc.on("exit", (code) => onChildExit(id, code));
  if (old) {
    log("Proxy auf", id, "umgeschaltet, beende", old.id, `nach ${config.drainMs / 1000}s`);
    setTimeout(() => stopChild(old.proc), config.drainMs).unref();
  }
  return null;
}

function onChildExit(id, code) {
  if (stopping || !active || active.id !== id || active.proc.exitCode === null) return;
  log("Aktives Release", id, "unerwartet beendet (Code", code, "), Neustart in 2s");
  const crashed = active;
  setTimeout(async () => {
    if (active !== crashed) return;
    active = null;
    const error = await activate(id);
    if (error) log("Neustart fehlgeschlagen:", error);
  }, 2_000);
}

// ---------------------------------------------------------------------------
// Umschalten auf Anforderung (pending.json)

async function handlePending() {
  if (switching) return;
  const request = readJson(file("pending.json"));
  if (!request) return;
  switching = true;
  try {
    rmSync(file("pending.json"), { force: true });
    const current = readJson(file("current.json"));
    const requestId = typeof request.requestId === "string" ? request.requestId.slice(0, 64) : null;
    if (!isRelease(request.id)) {
      writeStatus({ state: "failed", current: current?.id ?? null, attempted: request.id ?? null, requestId, error: "Release nicht gefunden" });
      return;
    }
    if (active && active.id === request.id) {
      writeStatus({ state: "ok", current: request.id, attempted: request.id, requestId, error: null });
      return;
    }
    writeStatus({ state: "switching", attempted: request.id, requestId, error: null });
    const error = await activate(request.id);
    if (error) {
      log("Release", request.id, "abgelehnt:", error);
      writeStatus({ state: "failed", current: active?.id ?? null, attempted: request.id, requestId, error });
      return;
    }
    writeJson(file("current.json"), { id: request.id, previous: current?.id ?? null, switchedAt: new Date().toISOString() });
    writeStatus({ state: "ok", current: request.id, previous: current?.id ?? null, attempted: request.id, requestId, error: null });
    prune([request.id, current?.id, readJson(file("base.json"))?.id]);
  } catch (error) {
    writeStatus({ state: "failed", current: active?.id ?? null, error: String(error?.message ?? error) });
  } finally {
    switching = false;
  }
}

// ---------------------------------------------------------------------------
// Proxy

function proxy(req, res) {
  if (!active) {
    res.writeHead(503, { "content-type": "text/plain; charset=utf-8", "retry-after": "5" });
    res.end("Next.js startet …");
    return;
  }
  const headers = { ...req.headers };
  headers["x-forwarded-for"] = [req.headers["x-forwarded-for"], req.socket.remoteAddress].filter(Boolean).join(", ");
  headers["x-forwarded-proto"] ??= "http";
  headers["x-forwarded-host"] ??= req.headers.host ?? "";
  const upstream = http.request({ host: "127.0.0.1", port: active.port, method: req.method, path: req.url, headers }, (upstreamRes) => {
    res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
    upstreamRes.pipe(res);
  });
  upstream.on("error", () => {
    if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
    res.end("Bad Gateway");
  });
  req.pipe(upstream);
}

// ---------------------------------------------------------------------------
// Start

async function main() {
  mkdirSync(join(config.releasesDir, "releases"), { recursive: true });
  const base = installBase();
  let current = readJson(file("current.json"));
  if (!current || base.changed || !isRelease(current.id)) {
    // Neues Image (build.sh) ersetzt den Stand im Volume; der Builder baut hochgeladene
    // Komponenten danach neu (status.baseChanged).
    current = { id: base.id, previous: current?.id ?? null, switchedAt: new Date().toISOString() };
    writeJson(file("current.json"), current);
  }
  writeStatus({ state: "starting", current: current.id, baseChanged: base.changed, base: base.id, error: null });

  const server = http.createServer(proxy);
  server.on("upgrade", (_req, socket) => socket.destroy());
  server.listen(config.port, () => log("Proxy lauscht auf Port", config.port));

  let error = await activate(current.id);
  if (error && current.id !== base.id) {
    log("Aktives Release", current.id, "startet nicht:", error, "→ Basis-Release");
    error = await activate(base.id);
    if (!error) writeJson(file("current.json"), { id: base.id, previous: current.id, switchedAt: new Date().toISOString() });
  }
  if (error) {
    log("Kein Release startfähig:", error);
    writeStatus({ state: "failed", current: null, error });
    process.exit(1);
  }
  writeStatus({ state: "ok", current: active.id, error: null });

  const check = () => void handlePending();
  try {
    watch(config.releasesDir, (_event, name) => name === "pending.json" && check());
  } catch {
    log("Dateiüberwachung nicht verfügbar, nur Polling");
  }
  setInterval(check, 2_000).unref();
  check();

  const shutdown = () => {
    stopping = true;
    server.close();
    if (active) stopChild(active.proc, 5_000);
    setTimeout(() => process.exit(0), 6_000).unref();
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    log("Fehler:", error);
    process.exit(1);
  });
}

export { config };
