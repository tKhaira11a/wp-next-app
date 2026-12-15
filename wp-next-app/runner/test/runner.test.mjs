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
 * Integrationstest: echter Runner-Prozess mit Fake-Releases (kleiner HTTP-Server statt Next).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import http from "node:http";

const RUNNER = resolve(import.meta.dirname, "../runner.mjs");

/** Fake-Release: antwortet mit seiner ID; "broken" liefert 500 auf der Probe-Seite. */
function fakeServer(label, mode = "ok") {
  return `
const http = require("node:http");
http.createServer((req, res) => {
  if (req.url === "/api/health/") { res.writeHead(${mode === "nohealth" ? 500 : 200}); return res.end("ok"); }
  res.writeHead(${mode === "broken" ? 500 : 200}, { "content-type": "text/plain" });
  res.end(${JSON.stringify(label)});
}).listen(Number(process.env.PORT), process.env.HOSTNAME);
`;
}

function makeRelease(dir, label, mode) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "server.js"), fakeServer(label, mode));
}

function fetchText(port, path = "/") {
  return new Promise((resolvePromise) => {
    http
      .get({ host: "127.0.0.1", port, path }, (res) => {
        let body = "";
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => resolvePromise({ status: res.statusCode, body }));
      })
      .on("error", () => resolvePromise({ status: 0, body: "" }));
  });
}

async function waitFor(fn, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error("Timeout");
}

const status = (root) => JSON.parse(readFileSync(join(root, "status.json"), "utf8"));

test("Basis-Release, Umschalten, fehlerhaftes Release, Rollback", async (t) => {
  const work = mkdtempSync(join(tmpdir(), "runner-"));
  const base = join(work, "base");
  const root = join(work, "volume");
  makeRelease(base, "base");
  mkdirSync(join(base, ".next"), { recursive: true });
  writeFileSync(join(base, ".next", "BUILD_ID"), "Abc_123");
  const port = 39000 + Math.floor(Math.random() * 500);
  const proc = spawn(process.execPath, [RUNNER], {
    env: {
      ...process.env,
      PORT: String(port),
      RELEASES_DIR: root,
      BASE_RELEASE_DIR: base,
      CHILD_PORTS: `${port + 1},${port + 2}`,
      DRAIN_MS: "200",
      START_TIMEOUT_MS: "4000",
      KEEP_RELEASES: "1",
    },
    stdio: process.env.DEBUG_RUNNER ? "inherit" : "ignore",
  });
  t.after(() => proc.kill("SIGTERM"));

  // 1. Basis-Release wird installiert und ausgeliefert.
  await waitFor(async () => (await fetchText(port)).body === "base");
  assert.equal(JSON.parse(readFileSync(join(root, "current.json"), "utf8")).id, "base-abc123");

  // 2. Neues Release r1: umschalten.
  makeRelease(join(root, "releases", "r1"), "r1");
  writeFileSync(join(root, "pending.json"), JSON.stringify({ id: "r1", requestId: "job-1" }));
  await waitFor(() => status(root).requestId === "job-1" && status(root).state === "ok");
  assert.equal((await fetchText(port)).body, "r1");
  assert.equal(JSON.parse(readFileSync(join(root, "current.json"), "utf8")).previous, "base-abc123");

  // 3. Fehlerhaftes Release (Probe 500): abgelehnt, r1 bleibt aktiv.
  makeRelease(join(root, "releases", "r2"), "r2", "broken");
  writeFileSync(join(root, "pending.json"), JSON.stringify({ id: "r2", requestId: "job-2" }));
  await waitFor(() => status(root).requestId === "job-2" && status(root).state === "failed");
  assert.match(status(root).error, /Probe/);
  assert.equal((await fetchText(port)).body, "r1");

  // 4. Unbekannte / ungültige ID.
  writeFileSync(join(root, "pending.json"), JSON.stringify({ id: "../etc", requestId: "job-3" }));
  await waitFor(() => status(root).requestId === "job-3");
  assert.equal(status(root).state, "failed");
  assert.equal((await fetchText(port)).body, "r1");

  // 5. Rollback auf die Basis.
  writeFileSync(join(root, "pending.json"), JSON.stringify({ id: "base-abc123", requestId: "job-4" }));
  await waitFor(() => status(root).requestId === "job-4" && status(root).state === "ok");
  assert.equal((await fetchText(port)).body, "base");

  // 6. Prune (KEEP_RELEASES=1): aktives, vorheriges und Basis bleiben.
  assert.ok(existsSync(join(root, "releases", "base-abc123")));
  assert.ok(existsSync(join(root, "releases", "r1")), "vorheriges Release bleibt");
});
