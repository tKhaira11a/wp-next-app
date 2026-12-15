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
import type { Logger } from "./logger.ts";
import { systemPrompt, VISION_PROMPT } from "./prompt.ts";
import { parseProviderConfig, ProviderError, type ProviderAdapter, type ProviderConfig } from "./providers/index.ts";
import type { ChatMessage, ContentPart, ToolCall } from "./providers/types.ts";
import { buildToolSet, coerceArguments, malformedJsonError, toolNameFor, truncate, type ToolSet } from "./tools.ts";
import { WpClient, type StoredMessage } from "./wp-client.ts";

/** Start-Payload von WP (HMAC-signiert). */
export interface RunStart {
  runId: number;
  conversationId: number;
  token: string;
  wpUrl: string;
  locale: string;
  user: { displayName: string };
  site: { name: string; url: string };
  provider: ProviderConfig;
  messages: ChatMessage[];
  limits: { maxRounds: number; maxSeconds: number };
}

export type RunEvent =
  | { seq: number; type: "status"; status: "running" }
  | { seq: number; type: "text"; delta: string }
  | { seq: number; type: "message"; text: string }
  | { seq: number; type: "tool"; phase: "start" | "end"; id: string; name: string; label: string; ok?: boolean; error?: string }
  | { seq: number; type: "changeset"; changeset: unknown }
  | { seq: number; type: "error"; message: string }
  | { seq: number; type: "end"; status: "done" | "failed" | "cancelled" };

type EventInput = RunEvent extends infer E ? (E extends { seq: number } ? Omit<E, "seq"> : never) : never;

export interface RunDeps {
  logger: Logger;
  providerFactory: (config: ProviderConfig) => ProviderAdapter;
  fetchImpl?: typeof fetch;
}

const MAX_TOKENS = 16_000;

const RETRY_NUDGE =
  "[Automatic note from the system, not from the user] Your last tool call failed, so nothing was changed. Fix the input according to the error and call the tool again now. Only if it cannot be done with the tools, explain briefly to the user why.";
const CONTINUE_NUDGE =
  "[Automatic note from the system, not from the user] So far you have only read data and changed nothing. If the user's request needs changes, make them now with the tools. If it is already fully answered, reply with exactly: DONE";
const EMPTY_NUDGE =
  "[Automatic note from the system, not from the user] Your last reply was empty. Continue with the user's request now: call the needed tool, or answer the user.";
const MAX_NUDGES = 2;

export function parseRunStart(data: unknown): RunStart {
  const d = (data ?? {}) as Record<string, unknown>;
  const runId = Number(d.runId);
  const conversationId = Number(d.conversationId);
  if (!Number.isInteger(runId) || runId <= 0 || !Number.isInteger(conversationId)) throw new ProviderError("bad_request", "runId fehlt");
  if (typeof d.token !== "string" || !d.token) throw new ProviderError("bad_request", "token fehlt");
  if (typeof d.wpUrl !== "string" || !/^https?:\/\/[^\s/@]+(:\d+)?\/?$/.test(d.wpUrl)) throw new ProviderError("bad_request", "wpUrl ungültig");
  if (!Array.isArray(d.messages)) throw new ProviderError("bad_request", "messages fehlen");
  const limits = (d.limits ?? {}) as Record<string, unknown>;
  const site = (d.site ?? {}) as Record<string, unknown>;
  const user = (d.user ?? {}) as Record<string, unknown>;
  return {
    runId,
    conversationId,
    token: d.token,
    wpUrl: d.wpUrl,
    locale: typeof d.locale === "string" ? d.locale : "de_DE",
    user: { displayName: typeof user.displayName === "string" ? user.displayName.slice(0, 100) : "" },
    site: { name: typeof site.name === "string" ? site.name.slice(0, 200) : "", url: typeof site.url === "string" ? site.url.slice(0, 300) : "" },
    provider: parseProviderConfig(d.provider),
    messages: d.messages as ChatMessage[],
    limits: {
      maxRounds: clamp(Number(limits.maxRounds) || 25, 1, 60),
      maxSeconds: clamp(Number(limits.maxSeconds) || 600, 30, 1800),
    },
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Ein Run: Agent-Loop (Modell ↔ Tools) mit Event-Puffer für den (resumable) Stream.
 * Der Run kennt keine Daten außer denen, die er über Abilities liest.
 */
export class Run {
  readonly id: number;
  readonly events: RunEvent[] = [];
  status: "running" | "done" | "failed" | "cancelled" = "running";
  endedAt = 0;

  private readonly start: RunStart;
  private readonly deps: RunDeps;
  private readonly abort = new AbortController();
  private readonly listeners = new Set<() => void>();
  private cancelled = false;
  private seq = 0;
  private rounds = 0;
  private usage = { inputTokens: 0, outputTokens: 0 };
  private pendingText = "";
  private flushTimer: NodeJS.Timeout | null = null;

  constructor(start: RunStart, deps: RunDeps) {
    this.id = start.runId;
    this.start = start;
    this.deps = deps;
  }

  /* ---------------- Events ---------------- */

  private emit(event: EventInput): void {
    if (event.type !== "text") this.flushText();
    this.events.push({ ...event, seq: ++this.seq } as RunEvent);
    // Puffer begrenzen; Text-Deltas sind beim Neuverbinden über "message" ohnehin vollständig.
    if (this.events.length > 5000) this.events.splice(0, this.events.length - 5000);
    for (const listener of this.listeners) listener();
  }

  /** Text-Deltas bündeln (alle 80 ms), damit WP/Browser nicht pro Token ein Event bekommen. */
  private text(delta: string): void {
    this.pendingText += delta;
    this.flushTimer ??= setTimeout(() => this.flushText(), 80);
  }

  private flushText(): void {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    if (!this.pendingText) return;
    const delta = this.pendingText;
    this.pendingText = "";
    this.events.push({ type: "text", delta, seq: ++this.seq });
    for (const listener of this.listeners) listener();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  eventsAfter(seq: number): RunEvent[] {
    return this.events.filter((event) => event.seq > seq);
  }

  get finished(): boolean {
    return this.status !== "running";
  }

  cancel(): void {
    this.cancelled = true;
    this.abort.abort();
  }

  /* ---------------- Loop ---------------- */

  async execute(): Promise<void> {
    const { logger } = this.deps;
    const wp = new WpClient(this.start.wpUrl, this.start.token, this.deps.fetchImpl);
    const deadline = setTimeout(() => this.abort.abort(new Error("timeout")), this.start.limits.maxSeconds * 1000);
    let status: "done" | "failed" | "cancelled" = "done";
    let errorCode = "";
    let userMessage = "";

    this.emit({ type: "status", status: "running" });
    try {
      const provider = this.deps.providerFactory(this.start.provider);
      const tools = buildToolSet(await wp.listAbilities(this.abort.signal));
      const messages = await this.prepareMessages(this.start.messages, tools);
      const system = systemPrompt({
        locale: this.start.locale,
        userName: this.start.user.displayName,
        siteName: this.start.site.name,
        siteUrl: this.start.site.url,
        components: tools.definitions.some((tool) => tool.name.endsWith("component_propose")),
      });

      let finished = false;
      // Schwächere (lokale) Modelle kündigen oft „ich versuche es erneut“ bzw. „jetzt ändere ich …“
      // an und beenden dann den Zug. Höchstens MAX_NUDGES-mal nachhaken (nur für das Modell, nicht
      // gespeichert): nach einem Tool-Fehler, oder wenn bisher nichts geändert wurde und die Antwort
      // keine Rückfrage ist (auch in der ersten Runde: „Ich erstelle jetzt …“ ohne Aufruf). Antwortet das Modell auf den zweiten Fall nur mit Text, bleibt die
      // erste Antwort die gültige.
      let lastRoundFailed = false;
      let wroteSomething = false;
      let nudges = 0;
      let heldAnswer: StoredMessage[] | null = null;
      while (!finished) {
        if (this.rounds >= this.start.limits.maxRounds) {
          errorCode = "max_rounds";
          userMessage = "Die Anfrage war zu umfangreich und wurde nach vielen Schritten angehalten. Bisherige Änderungen stehen im Entwurf.";
          status = "failed";
          break;
        }
        this.rounds++;
        // Denkphase als Schritt anzeigen (feste ID: die UI ersetzt den Eintrag statt neue anzuhängen).
        let thinking = false;
        const onReasoning = () => {
          if (thinking) return;
          thinking = true;
          this.emit({ type: "tool", phase: "start", id: "thinking", name: "thinking", label: "Denkt nach" });
        };
        const result = await provider.chat({
          model: this.start.provider.model,
          system,
          messages,
          tools: tools.definitions,
          maxTokens: MAX_TOKENS,
          signal: this.abort.signal,
          onText: (delta) => this.text(delta),
          onReasoning,
        });
        if (thinking) this.emit({ type: "tool", phase: "end", id: "thinking", name: "thinking", label: "Denkt nach", ok: true });
        this.usage.inputTokens += result.usage.inputTokens;
        this.usage.outputTokens += result.usage.outputTokens;
        messages.push({ role: "assistant", text: result.text, toolCalls: result.toolCalls, raw: result.raw });
        this.flushText();
        if (result.text) this.emit({ type: "message", text: result.text });

        const stored: StoredMessage[] = [];
        const assistantParts: Array<Record<string, unknown>> = [];
        if (result.text) assistantParts.push({ type: "text", text: result.text });
        for (const call of result.toolCalls) {
          assistantParts.push({ type: "tool_call", id: call.id, name: tools.byTool.get(call.name)?.name ?? call.name, input: call.arguments });
        }
        if (assistantParts.length) stored.push({ role: "assistant", parts: assistantParts });

        if (result.stopReason === "refusal") {
          userMessage = "Das Modell hat diese Anfrage abgelehnt.";
          errorCode = "refusal";
          status = "failed";
          await wp.saveMessages(this.id, stored);
          break;
        }
        const textOnly = !result.toolCalls.length && result.stopReason !== "max_tokens";
        if (textOnly && nudges < MAX_NUDGES) {
          const empty = result.text.trim() === "";
          const nudge = lastRoundFailed
            ? RETRY_NUDGE
            : empty && !heldAnswer
              ? EMPTY_NUDGE
              : !wroteSomething && !heldAnswer && result.text.trim() !== "" && !result.text.trim().endsWith("?")
              ? CONTINUE_NUDGE
              : null;
          if (nudge) {
            nudges++;
            lastRoundFailed = false;
            if (nudge === CONTINUE_NUDGE) heldAnswer = stored;
            else await wp.saveMessages(this.id, stored);
            messages.push({ role: "user", content: [{ type: "text", text: nudge }] });
            continue;
          }
        }
        if (!result.toolCalls.length) {
          if (result.stopReason === "max_tokens") {
            errorCode = "max_tokens";
            userMessage = "Die Antwort war zu lang und wurde abgeschnitten.";
            status = "failed";
          } else if (!result.text.trim() && !heldAnswer && !wroteSomething) {
            // Nur gedacht, nie geantwortet (beobachtet bei qwen3.5): nicht stumm enden.
            errorCode = "empty_response";
            userMessage = "Das Modell hat keine Antwort geliefert. Bitte die Anfrage noch einmal senden.";
            status = "failed";
          }
          // Nach dem „weiter?“-Hinweis nur Text: die erste Antwort gilt (keine doppelte Antwort).
          await wp.saveMessages(this.id, heldAnswer ?? stored);
          finished = true;
          break;
        }
        if (heldAnswer) {
          await wp.saveMessages(this.id, heldAnswer);
          heldAnswer = null;
        }

        const toolParts: Array<Record<string, unknown>> = [];
        let roundFailed = false;
        for (const call of result.toolCalls) {
          const outcome = await this.runTool(wp, tools, call);
          messages.push({ role: "tool", toolCallId: call.id, content: outcome.content, isError: !outcome.ok });
          toolParts.push({ type: "tool_result", toolCallId: call.id, name: outcome.ability, ok: outcome.ok, content: outcome.content });
          if (!outcome.ok) roundFailed = true;
          else if (outcome.writes) wroteSomething = true;
        }
        lastRoundFailed = roundFailed;
        stored.push({ role: "tool", parts: toolParts });
        await wp.saveMessages(this.id, stored);
      }
    } catch (error) {
      if (this.cancelled) {
        status = "cancelled";
      } else if (this.abort.signal.aborted) {
        status = "failed";
        errorCode = "timeout";
        userMessage = "Die Anfrage hat zu lange gedauert und wurde abgebrochen. Bisherige Änderungen stehen im Entwurf.";
      } else {
        status = "failed";
        errorCode = error instanceof ProviderError ? `provider_${error.code}` : "agent_error";
        userMessage = friendlyError(error);
        logger.warn("Run fehlgeschlagen", { runId: this.id, code: errorCode, message: error instanceof ProviderError ? error.message : String((error as Error)?.message ?? error) });
      }
    } finally {
      clearTimeout(deadline);
    }

    if (userMessage) this.emit({ type: "error", message: userMessage });
    try {
      const finish = await wp.finish(this.id, {
        status,
        rounds: this.rounds,
        tokensIn: this.usage.inputTokens,
        tokensOut: this.usage.outputTokens,
        errorCode,
        errorMessage: errorCode,
        userMessage,
      });
      if (finish.changeset) this.emit({ type: "changeset", changeset: finish.changeset });
    } catch (error) {
      logger.error("Run-Ende nicht an WP gemeldet", { runId: this.id, error: String((error as Error)?.message ?? error) });
    }
    this.status = status;
    this.endedAt = Date.now();
    this.emit({ type: "end", status });
    logger.info("Run beendet", { runId: this.id, status, rounds: this.rounds, usageIn: this.usage.inputTokens, usageOut: this.usage.outputTokens });
  }

  private async runTool(wp: WpClient, tools: ToolSet, call: ToolCall): Promise<{ ok: boolean; content: string; ability: string; writes: boolean }> {
    const ability = tools.byTool.get(call.name);
    const label = ability?.label ?? call.name;
    this.emit({ type: "tool", phase: "start", id: call.id, name: ability?.name ?? call.name, label });
    let ok = false;
    let content: string;
    if (!ability) {
      content = JSON.stringify({ error: `Unknown tool "${call.name}".` });
    } else if ("_raw" in call.arguments) {
      content = JSON.stringify({ error: "Arguments were not valid JSON. Send one JSON object matching the schema, with real values (look up IDs with the read tools first), no placeholders like <post_id> and no comments." });
    } else {
      try {
        const definition = tools.definitions.find((d) => d.name === call.name);
        const args = coerceArguments(call.arguments, definition?.parameters) as Record<string, unknown>;
        const malformed = malformedJsonError(args, definition?.parameters);
        if (malformed) {
          content = JSON.stringify({ error: malformed });
        } else {
          const result = await wp.runAbility(ability, args, this.abort.signal);
          ok = result.ok;
          content = result.ok ? result.body : errorBody(result.body, result.status);
        }
      } catch (error) {
        if (this.abort.signal.aborted) throw error;
        content = JSON.stringify({ error: "WordPress did not respond." });
      }
    }
    content = truncate(content);
    this.emit({ type: "tool", phase: "end", id: call.id, name: ability?.name ?? call.name, label, ok, ...(ok ? {} : { error: shortError(content) }) });
    return { ok, content, ability: ability?.name ?? call.name, writes: !ability?.meta?.annotations?.readonly };
  }

  /**
   * Verlauf aus WP: Tool-Namen auf Provider-Namen abbilden; ohne Vision-fähiges Hauptmodell
   * die Bilder der letzten Nachricht vom Vision-Modell beschreiben lassen.
   */
  private async prepareMessages(history: ChatMessage[], tools: ToolSet): Promise<ChatMessage[]> {
    const known = new Set(tools.byTool.keys());
    const messages: ChatMessage[] = history.map((message) => {
      if (message.role !== "assistant") return message;
      return {
        role: "assistant",
        text: typeof message.text === "string" ? message.text : "",
        toolCalls: (message.toolCalls ?? []).map((call) => {
          // Gespeichert ist der Ability-Name; unbekannte Tools bleiben stehen (das Modell sieht sie nur im Verlauf).
          const name = toolNameFor(call.name);
          return { id: call.id, name: known.has(name) ? name : call.name.replace(/[^a-zA-Z0-9_-]/g, "_"), arguments: call.arguments ?? {} };
        }),
      };
    });
    const vision = this.start.provider.visionModel;
    if (!vision || vision === this.start.provider.model) return messages;

    const visionProvider = this.deps.providerFactory({ ...this.start.provider, model: vision });
    for (const message of messages) {
      if (message.role !== "user" || !message.content.some((part) => part.type === "image")) continue;
      const content: ContentPart[] = [];
      for (const part of message.content) {
        if (part.type !== "image") {
          content.push(part);
          continue;
        }
        this.emit({ type: "tool", phase: "start", id: "vision", name: "vision", label: "Bild ansehen" });
        const description = await visionProvider.chat({
          model: vision,
          system: "You describe images.",
          messages: [{ role: "user", content: [part, { type: "text", text: VISION_PROMPT }] }],
          tools: [],
          maxTokens: 1500,
          signal: this.abort.signal,
        });
        this.emit({ type: "tool", phase: "end", id: "vision", name: "vision", label: "Bild ansehen", ok: true });
        content.push({ type: "text", text: `[Image description by the vision model]\n${description.text}` });
      }
      message.content = content;
    }
    return messages;
  }
}

function errorBody(body: string, status: number): string {
  try {
    const data = JSON.parse(body) as { code?: string; message?: string };
    if (data.message) return JSON.stringify({ error: data.message, code: data.code, status });
  } catch {
    // kein JSON
  }
  return JSON.stringify({ error: `HTTP ${status}` });
}

function shortError(content: string): string {
  try {
    const data = JSON.parse(content) as { error?: string };
    if (data.error) return data.error.slice(0, 200);
  } catch {
    // kein JSON
  }
  return content.slice(0, 200);
}

function friendlyError(error: unknown): string {
  if (error instanceof ProviderError) {
    switch (error.code) {
      case "auth":
        return "Der AI-Provider hat den Zugang abgelehnt. Bitte einen Administrator, den API-Key zu prüfen.";
      case "not_found":
        return "Das eingestellte Modell wurde beim Provider nicht gefunden. Bitte einen Administrator, die Einstellungen zu prüfen.";
      case "rate_limit":
        return "Der AI-Provider ist gerade ausgelastet. Bitte in einer Minute erneut versuchen.";
      case "timeout":
      case "network":
        return "Der AI-Provider ist nicht erreichbar. Bitte später erneut versuchen.";
      case "bad_request":
        return "Der AI-Provider hat die Anfrage abgelehnt. Möglicherweise unterstützt das Modell keine Werkzeuge.";
      default:
        return "Beim AI-Provider ist ein Fehler aufgetreten. Bitte erneut versuchen.";
    }
  }
  return "Die Anfrage konnte nicht ausgeführt werden. Bitte erneut versuchen.";
}

/** Hält laufende und kürzlich beendete Runs (für das Nachladen der Events). */
export class RunManager {
  private readonly runs = new Map<number, Run>();
  private readonly deps: RunDeps;
  private readonly keepMs: number;

  constructor(deps: RunDeps, keepMs = 10 * 60_000) {
    this.deps = deps;
    this.keepMs = keepMs;
    setInterval(() => this.cleanup(), 60_000).unref();
  }

  start(data: RunStart): Run | null {
    const existing = this.runs.get(data.runId);
    if (existing) return null;
    const run = new Run(data, this.deps);
    this.runs.set(run.id, run);
    void run.execute();
    return run;
  }

  get(id: number): Run | undefined {
    return this.runs.get(id);
  }

  private cleanup(): void {
    const now = Date.now();
    for (const [id, run] of this.runs) {
      if (run.finished && now - run.endedAt > this.keepMs) this.runs.delete(id);
    }
  }
}
