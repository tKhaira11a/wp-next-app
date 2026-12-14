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

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { fileURLToPath } from "node:url";
import { runConnectionTest } from "./connection-test.ts";
import { HmacVerifier } from "./hmac.ts";
import { createLogger, type Logger } from "./logger.ts";
import {
  createProvider,
  parseProviderConfig,
  ProviderError,
  timeoutFor,
  timeoutsFromEnv,
  type ProviderAdapter,
  type ProviderConfig,
  type Timeouts,
} from "./providers/index.ts";
import { parseRunStart, RunManager, type Run, type RunEvent } from "./run.ts";

/**
 * vibe-agent: nur im internen Docker-Netz erreichbar (keine `ports:` in Compose).
 * Jeder Aufruf außer /health muss von WordPress HMAC-signiert sein.
 *
 * M2: GET /health, POST /v1/provider/test
 * M3: POST /v1/runs (Start), GET /v1/runs/{id}/events (SSE bzw. ?mode=poll), POST /v1/runs/{id}/cancel
 */

const MAX_BODY_BYTES = 64 * 1024;
/** Run-Start enthält den Verlauf inkl. Bilder (Base64) der letzten Nachricht. */
const MAX_RUN_BODY_BYTES = 25 * 1024 * 1024;
const SSE_MAX_MS = 280_000;
const POLL_WAIT_MS = 25_000;

export interface AgentServerOptions {
  secret: string;
  logger?: Logger;
  providerFactory?: (config: ProviderConfig) => ProviderAdapter;
  /** Provider für Runs (längere Timeouts als der Verbindungstest). */
  runProviderFactory?: (config: ProviderConfig) => ProviderAdapter;
  fetchImpl?: typeof fetch;
  /** LLM-Timeouts (Default: aus der Umgebung, siehe providers/timeouts.ts) */
  timeouts?: Timeouts;
}

export function createAgentServer(options: AgentServerOptions): Server {
  const verifier = new HmacVerifier(options.secret);
  const logger = options.logger ?? createLogger();
  const timeouts = options.timeouts ?? timeoutsFromEnv();
  // Verbindungstest: höchstens testMs pro Anfrage (der Browser wartet), sonst wie im Run.
  const providerFactory =
    options.providerFactory ??
    ((config: ProviderConfig) => createProvider(config, { timeoutMs: Math.min(timeoutFor(config, timeouts), timeouts.testMs) }));
  const runs = new RunManager({
    logger,
    providerFactory:
      options.runProviderFactory ??
      options.providerFactory ??
      ((config: ProviderConfig) => createProvider(config, { timeoutMs: timeoutFor(config, timeouts) })),
    fetchImpl: options.fetchImpl,
  });

  return createServer(async (req, res) => {
    const path = req.url ?? "/";
    try {
      if (req.method === "GET" && path === "/health") {
        return send(res, 200, { status: "ok" });
      }
      const runRoute = /^\/v1\/runs(?:\/(\d+)\/(events|cancel))?(?:\?.*)?$/.exec(path);
      if (runRoute) {
        const body = req.method === "POST" ? await readBody(req, runRoute[1] ? MAX_BODY_BYTES : MAX_RUN_BODY_BYTES) : Buffer.alloc(0);
        const check = verifier.verify(req.headers, req.method ?? "GET", path, body);
        if (!check.ok) {
          logger.warn("Signatur abgelehnt", { path: path.split("?")[0], reason: check.reason });
          return send(res, 401, { error: "unauthorized" });
        }
        if (!runRoute[1] && req.method === "POST") return handleRunStart(body, res, runs, logger);
        const run = runs.get(Number(runRoute[1]));
        if (runRoute[2] === "cancel" && req.method === "POST") {
          if (!run) return send(res, 404, { error: "not_found" });
          run.cancel();
          return send(res, 202, { status: "cancelling" });
        }
        if (runRoute[2] === "events" && req.method === "GET") {
          const query = new URLSearchParams(path.split("?")[1] ?? "");
          const after = Math.max(0, Number(query.get("after")) || 0);
          return query.get("mode") === "poll" ? pollEvents(res, run, after) : streamEvents(req, res, run, after);
        }
        return send(res, 405, { error: "method_not_allowed" });
      }
      if (req.method === "POST" && path === "/v1/provider/test") {
        const body = await readBody(req);
        const check = verifier.verify(req.headers, req.method, path, body);
        if (!check.ok) {
          logger.warn("Signatur abgelehnt", { path, reason: check.reason });
          return send(res, 401, { error: "unauthorized" });
        }
        return await handleProviderTest(body, res, logger, providerFactory, timeouts, options.fetchImpl);
      }
      return send(res, 404, { error: "not_found" });
    } catch (error) {
      if (error instanceof BodyTooLargeError) return send(res, 413, { error: "too_large" });
      logger.error("Unerwarteter Fehler", { path, error });
      return send(res, 500, { error: "internal" });
    }
  });
}

function handleRunStart(body: Buffer, res: ServerResponse, runs: RunManager, logger: Logger): void {
  let start;
  try {
    start = parseRunStart(JSON.parse(body.toString("utf8")));
  } catch (error) {
    const message = error instanceof ProviderError ? error.message : "Ungültige Anfrage";
    return send(res, 400, { error: "bad_request", message });
  }
  const run = runs.start(start);
  if (!run) return send(res, 409, { error: "exists" });
  // Nur Metadaten: kein Token, kein Key, keine Inhalte.
  logger.info("Run gestartet", { runId: start.runId, providerType: start.provider.type, model: start.provider.model, messages: start.messages.length });
  send(res, 202, { runId: start.runId });
}

/** Unbekannter Run (z. B. nach Neustart des Agents): dem Client das Ende melden. */
const UNKNOWN_END = { seq: Number.MAX_SAFE_INTEGER, type: "end", status: "failed" } as const;

function sseWrite(res: ServerResponse, event: RunEvent | typeof UNKNOWN_END): void {
  res.write(`id: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`);
}

function streamEvents(req: IncomingMessage, res: ServerResponse, run: Run | undefined, after: number): void {
  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-store",
    "x-accel-buffering": "no",
  });
  if (!run) {
    sseWrite(res, UNKNOWN_END);
    return void res.end();
  }
  let last = after;
  const flush = () => {
    for (const event of run.eventsAfter(last)) {
      sseWrite(res, event);
      last = event.seq;
    }
    if (run.finished && !run.eventsAfter(last).length) close();
  };
  const heartbeat = setInterval(() => res.write(": ping\n\n"), 15_000);
  const limit = setTimeout(() => close(), SSE_MAX_MS);
  let closed = false;
  const unsubscribe = run.subscribe(flush);
  function close() {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    clearTimeout(limit);
    unsubscribe();
    res.end();
  }
  req.on("close", close);
  flush();
}

function pollEvents(res: ServerResponse, run: Run | undefined, after: number): void {
  if (!run) return send(res, 200, { events: [UNKNOWN_END], done: true });
  const respond = () => {
    if (res.writableEnded) return;
    clearTimeout(timer);
    unsubscribe();
    const events = run.eventsAfter(after);
    send(res, 200, { events, done: run.finished && events.length > 0 && events[events.length - 1]?.type === "end" });
  };
  const timer = setTimeout(respond, POLL_WAIT_MS);
  const unsubscribe = run.subscribe(() => {
    // Kurz sammeln, damit nicht jedes Text-Delta einen eigenen Poll auslöst.
    setTimeout(() => {
      if (!res.writableEnded) respond();
    }, 150);
  });
  if (run.eventsAfter(after).length) respond();
}

async function handleProviderTest(
  body: Buffer,
  res: ServerResponse,
  logger: Logger,
  providerFactory: (config: ProviderConfig) => ProviderAdapter,
  timeouts: Timeouts,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  let config: ProviderConfig;
  try {
    const data = JSON.parse(body.toString("utf8")) as { provider?: unknown };
    config = parseProviderConfig(data.provider);
  } catch (error) {
    const message = error instanceof ProviderError ? error.message : "Ungültige Anfrage";
    return send(res, 400, { error: "bad_request", message });
  }

  let provider: ProviderAdapter;
  try {
    provider = providerFactory(config);
  } catch (error) {
    const message = error instanceof ProviderError ? error.message : "Provider nicht konfigurierbar";
    return send(res, 400, { error: "bad_request", message });
  }

  const requestTimeoutMs = Math.min(timeoutFor(config, timeouts), timeouts.testMs);
  // Gesamtgrenze: zwei Anfragen (Tool, Bild) plus Vorabprüfung. WP wartet etwas länger (NPVC_Rest).
  const result = await runConnectionTest(config, provider, {
    signal: AbortSignal.timeout(requestTimeoutMs * 2 + 30_000),
    fetchImpl,
    requestTimeoutMs,
  });
  // Nur Metadaten loggen: kein Key, keine Base-URL-Parameter, keine Antworttexte.
  logger.info("Verbindungstest", {
    providerType: config.type,
    model: config.model,
    ok: result.ok,
    toolCalling: result.toolCalling.code,
    vision: result.vision?.code ?? null,
    latencyMs: result.latencyMs,
    coldStart: result.coldStart,
  });
  send(res, 200, result);
}

class BodyTooLargeError extends Error {}

async function readBody(req: IncomingMessage, limit = MAX_BODY_BYTES): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new BodyTooLargeError();
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

function send(res: ServerResponse, status: number, data: unknown): void {
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-store",
  });
  res.end(payload);
}

// Direktstart (node src/server.ts), nicht beim Import in Tests.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const logger = createLogger();
  const secret = process.env.VIBE_AGENT_SECRET ?? "";
  const port = Number(process.env.PORT ?? 7070);
  let server: Server;
  try {
    server = createAgentServer({ secret, logger });
  } catch (error) {
    logger.error("Start abgebrochen", { error });
    process.exit(1);
  }
  server.listen(port, () => logger.info("vibe-agent bereit", { port }));
  const shutdown = () => server.close(() => process.exit(0));
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}
