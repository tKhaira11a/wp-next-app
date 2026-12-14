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
import { createProvider, parseProviderConfig, ProviderError, type ProviderAdapter, type ProviderConfig } from "./providers/index.ts";

/**
 * vibe-agent: nur im internen Docker-Netz erreichbar (keine `ports:` in Compose).
 * Jeder Aufruf außer /health muss von WordPress HMAC-signiert sein.
 *
 * M2: GET /health, POST /v1/provider/test
 * M3: Runs (Start, Abbruch, Event-Stream)
 */

const MAX_BODY_BYTES = 64 * 1024;

export interface AgentServerOptions {
  secret: string;
  logger?: Logger;
  providerFactory?: (config: ProviderConfig) => ProviderAdapter;
}

export function createAgentServer(options: AgentServerOptions): Server {
  const verifier = new HmacVerifier(options.secret);
  const logger = options.logger ?? createLogger();
  const providerFactory = options.providerFactory ?? ((config: ProviderConfig) => createProvider(config));

  return createServer(async (req, res) => {
    const path = req.url ?? "/";
    try {
      if (req.method === "GET" && path === "/health") {
        return send(res, 200, { status: "ok" });
      }
      if (req.method === "POST" && path === "/v1/provider/test") {
        const body = await readBody(req);
        const check = verifier.verify(req.headers, req.method, path, body);
        if (!check.ok) {
          logger.warn("Signatur abgelehnt", { path, reason: check.reason });
          return send(res, 401, { error: "unauthorized" });
        }
        return await handleProviderTest(body, res, logger, providerFactory);
      }
      return send(res, 404, { error: "not_found" });
    } catch (error) {
      if (error instanceof BodyTooLargeError) return send(res, 413, { error: "too_large" });
      logger.error("Unerwarteter Fehler", { path, error });
      return send(res, 500, { error: "internal" });
    }
  });
}

async function handleProviderTest(
  body: Buffer,
  res: ServerResponse,
  logger: Logger,
  providerFactory: (config: ProviderConfig) => ProviderAdapter,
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

  const result = await runConnectionTest(config, provider, { signal: AbortSignal.timeout(120_000) });
  // Nur Metadaten loggen: kein Key, keine Base-URL-Parameter, keine Antworttexte.
  logger.info("Verbindungstest", {
    providerType: config.type,
    model: config.model,
    ok: result.ok,
    toolCalling: result.toolCalling.code,
    vision: result.vision?.code ?? null,
    latencyMs: result.latencyMs,
  });
  send(res, 200, result);
}

class BodyTooLargeError extends Error {}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new BodyTooLargeError();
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
