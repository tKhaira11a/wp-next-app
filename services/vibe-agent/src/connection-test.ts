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

import { crc32, deflateSync } from "node:zlib";
import { ProviderError, type ProviderAdapter, type ProviderConfig } from "./providers/index.ts";

/**
 * Verbindungstest für die Settings-Seite: prüft Erreichbarkeit/Key, Tool-Calling (Pflicht)
 * und Bild-Input (Pflicht für Screenshots als Design-Referenz).
 *
 * OpenAI-kompatible Server werden vorab kurz geprüft (GET /models, bei Ollama /api/ps):
 * nicht erreichbar oder Modell unbekannt ist ein echter Fehler (sofort, ohne langes Warten);
 * ist der Server erreichbar und läuft danach die Anfrage in den Timeout, lädt das Modell
 * vermutlich noch (Kaltstart) → Code "cold_start" statt Fehler.
 *
 * Ergebnis-Codes statt Texte: WordPress übersetzt sie per i18n. `detail` enthält nur die
 * (bereits redigierte) Fehlermeldung des Providers.
 */

export type CheckCode =
  | "ok"
  | "tool_calling_unsupported"
  | "vision_unsupported"
  | "vision_unclear"
  | "cold_start"
  | "provider_error";

export interface CheckResult {
  ok: boolean;
  code: CheckCode;
  model: string;
  detail?: string;
  errorCode?: ProviderError["code"];
}

/** Ergebnis der Vorabprüfung (nur OpenAI-kompatibel). null = nicht feststellbar. */
export interface ServerProbe {
  reachable: boolean;
  modelListed: boolean | null;
  /** Ollama: Modell war vor dem Test schon im Speicher */
  modelLoaded: boolean | null;
}

export interface ConnectionTestResult {
  ok: boolean;
  latencyMs: number;
  server: ServerProbe | null;
  /** Modell war nicht geladen; die Latenz enthält den Ladevorgang. */
  coldStart: boolean;
  toolCalling: CheckResult;
  /** null, wenn der Tool-Test schon an Erreichbarkeit/Key scheiterte */
  vision: CheckResult | null;
}

const STATUS_TOOL = {
  name: "report_status",
  description: "Meldet das Ergebnis des Verbindungstests.",
  parameters: {
    type: "object",
    properties: { status: { type: "string", enum: ["ok"] } },
    required: ["status"],
    additionalProperties: false,
  },
};

const COLOR_TOOL = {
  name: "report_color",
  description: "Meldet die vorherrschende Farbe des Bildes als englisches Wort.",
  parameters: {
    type: "object",
    properties: { color: { type: "string" } },
    required: ["color"],
    additionalProperties: false,
  },
};

const MAX_TOKENS = 1024;

export async function runConnectionTest(
  config: ProviderConfig,
  provider: ProviderAdapter,
  options: { signal?: AbortSignal; now?: () => number; fetchImpl?: typeof fetch; requestTimeoutMs?: number } = {},
): Promise<ConnectionTestResult> {
  const now = options.now ?? Date.now;
  const started = now();

  let server: ServerProbe | null = null;
  if (config.type === "openai-compatible") {
    const probe = await probeServer(config, options.fetchImpl ?? fetch, options.signal);
    server = probe.server;
    if (probe.error) {
      return { ok: false, latencyMs: now() - started, server, coldStart: false, toolCalling: providerFailure(config.model, probe.error), vision: null };
    }
  }
  const coldStart = server?.modelLoaded === false;
  const failure = (model: string, error: unknown): CheckResult =>
    error instanceof ProviderError && error.code === "timeout" && server?.reachable
      ? {
          ok: false,
          code: "cold_start",
          model,
          detail: options.requestTimeoutMs ? `Keine Antwort nach ${Math.round(options.requestTimeoutMs / 1000)} s` : undefined,
          errorCode: "timeout",
        }
      : providerFailure(model, error);

  let toolCalling: CheckResult;
  try {
    const result = await provider.chat({
      model: config.model,
      system:
        "Du bist ein automatischer Verbindungstest. Rufe genau einmal das Tool report_status mit status \"ok\" auf. Schreibe keinen Text.",
      messages: [{ role: "user", content: [{ type: "text", text: "Verbindungstest starten." }] }],
      tools: [STATUS_TOOL],
      maxTokens: MAX_TOKENS,
      signal: options.signal,
    });
    const called = result.toolCalls.some((call) => call.name === STATUS_TOOL.name);
    toolCalling = called
      ? { ok: true, code: "ok", model: config.model }
      : {
          ok: false,
          code: "tool_calling_unsupported",
          model: config.model,
          detail: result.stopReason === "refusal" ? "refusal" : result.stopReason === "max_tokens" ? "max_tokens" : undefined,
        };
  } catch (error) {
    return { ok: false, latencyMs: now() - started, server, coldStart, toolCalling: failure(config.model, error), vision: null };
  }

  const visionModel = config.visionModel ?? config.model;
  let vision: CheckResult;
  try {
    const result = await provider.chat({
      model: visionModel,
      system:
        "Du bist ein automatischer Bildtest. Sieh dir das Bild an und rufe genau einmal das Tool report_color mit der vorherrschenden Farbe auf (ein englisches Wort). Schreibe keinen Text.",
      messages: [
        {
          role: "user",
          content: [
            { type: "image", mediaType: "image/png", base64: RED_PNG_BASE64 },
            { type: "text", text: "Welche Farbe hat dieses Bild?" },
          ],
        },
      ],
      tools: [COLOR_TOOL],
      maxTokens: MAX_TOKENS,
      signal: options.signal,
    });
    const answer =
      String(result.toolCalls.find((call) => call.name === COLOR_TOOL.name)?.arguments.color ?? "") || result.text;
    vision = /red|rot/i.test(answer)
      ? { ok: true, code: "ok", model: visionModel }
      : // Bild wurde angenommen, aber nicht erkannt: kein harter Fehler, aber ein Hinweis.
        { ok: true, code: "vision_unclear", model: visionModel, detail: answer.slice(0, 80) || undefined };
  } catch (error) {
    vision =
      error instanceof ProviderError && error.code === "bad_request"
        ? { ok: false, code: "vision_unsupported", model: visionModel, detail: error.message, errorCode: error.code }
        : failure(visionModel, error);
  }

  return { ok: toolCalling.ok && vision.ok, latencyMs: now() - started, server, coldStart, toolCalling, vision };
}

/** Schnelle Vorabprüfung eines OpenAI-kompatiblen Servers (ohne das Modell zu laden). */
export async function probeServer(
  config: ProviderConfig,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<{ server: ServerProbe; error?: ProviderError }> {
  const base = config.baseUrl.replace(/\/+$/, "");
  const headers: Record<string, string> = config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : {};
  const timeout = (ms: number) => (signal ? AbortSignal.any([signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms));
  const server: ServerProbe = { reachable: false, modelListed: null, modelLoaded: null };

  let response: Response;
  try {
    response = await fetchImpl(`${base}/models`, { headers, signal: timeout(10_000), redirect: "manual" });
  } catch (error) {
    const name = (error as Error)?.name;
    const detail = name === "TimeoutError" ? "Server antwortet nicht (10 s)" : `Server nicht erreichbar (${causeCode(error)})`;
    return { server, error: new ProviderError("network", detail) };
  }
  server.reachable = true;
  if (response.status === 401 || response.status === 403) {
    return { server, error: new ProviderError("auth", `HTTP ${response.status} beim Abruf der Modellliste`, response.status) };
  }
  if (response.ok) {
    const ids = await response
      .json()
      .then((data: { data?: Array<{ id?: unknown }> }) => (Array.isArray(data?.data) ? data.data.map((m) => String(m?.id ?? "")) : []))
      .catch(() => [] as string[]);
    if (ids.length) {
      server.modelListed = ids.some((id) => sameModel(id, config.model));
      if (!server.modelListed) {
        const shown = ids.slice(0, 5).join(", ") + (ids.length > 5 ? " …" : "");
        return { server, error: new ProviderError("not_found", `Modell „${config.model}“ ist auf dem Server nicht vorhanden. Vorhanden: ${shown}`) };
      }
    }
  } else {
    await response.body?.cancel().catch(() => undefined);
  }

  // Ollama: welche Modelle sind gerade geladen? (andere Server: 404 → unbekannt)
  try {
    const origin = base.replace(/\/v1$/, "");
    const ps = await fetchImpl(`${origin}/api/ps`, { headers, signal: timeout(5_000), redirect: "manual" });
    if (ps.ok) {
      const data = (await ps.json()) as { models?: Array<{ name?: string; model?: string }> };
      if (Array.isArray(data?.models)) {
        server.modelLoaded = data.models.some((m) => sameModel(String(m?.name ?? m?.model ?? ""), config.model));
      }
    } else {
      await ps.body?.cancel().catch(() => undefined);
    }
  } catch {
    // nicht feststellbar
  }
  return { server };
}

/** Ollama ergänzt fehlende Tags um ":latest". */
function sameModel(id: string, model: string): boolean {
  const norm = (value: string) => (value.includes(":") ? value : `${value}:latest`);
  return id === model || norm(id) === norm(model);
}

function causeCode(error: unknown): string {
  const cause = (error as { cause?: { code?: string } })?.cause;
  return cause?.code ?? "Netzwerkfehler";
}

function providerFailure(model: string, error: unknown): CheckResult {
  if (error instanceof ProviderError) {
    return { ok: false, code: "provider_error", model, detail: error.message, errorCode: error.code };
  }
  return { ok: false, code: "provider_error", model, detail: "Unerwarteter Fehler", errorCode: "unknown" };
}

/** 32×32 einfarbig rotes PNG, zur Laufzeit erzeugt (keine Binärdatei im Repo). */
export const RED_PNG_BASE64 = solidPng(32, 32, [220, 20, 20]).toString("base64");

function solidPng(width: number, height: number, [r, g, b]: [number, number, number]): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const typeAndData = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(typeAndData) >>> 0);
    return Buffer.concat([length, typeAndData, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // Bit-Tiefe
  header[9] = 2; // RGB
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x++) row.set([r, g, b], 1 + x * 3);
  const pixels = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(pixels)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
