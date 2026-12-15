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
 * Kindprozesse des Builders. Builds führen untrusted Komponenten-Code aus (next build rendert
 * Seiten vor), deshalb:
 *  - minimale Umgebung: nur explizit übergebene Variablen, nie VIBE_BUILDER_SECRET;
 *  - optional ein eigener, unprivilegierter User (BUILD_UID/BUILD_GID), der weder die Umgebung
 *    des Hauptprozesses (/proc/1/environ) noch das Git-Repo lesen kann;
 *  - Zeitlimit, begrenzter Log-Puffer.
 */

import { spawn } from "node:child_process";

export interface ExecOptions {
  cwd: string;
  env?: Record<string, string>;
  timeoutMs?: number;
  /** Als Build-User ausführen (untrusted Code). */
  sandboxed?: boolean;
  onOutput?: (chunk: string) => void;
}

export interface ExecResult {
  code: number | null;
  output: string;
  timedOut: boolean;
}

const MAX_OUTPUT = 200_000;

export function buildUser(): { uid: number; gid: number } | null {
  const uid = Number(process.env.BUILD_UID ?? "");
  const gid = Number(process.env.BUILD_GID ?? "");
  if (!Number.isInteger(uid) || !Number.isInteger(gid) || uid <= 0) return null;
  // Nur wenn der Hauptprozess die Rechte hat (root mit CAP_SETUID im Container).
  return process.getuid?.() === 0 ? { uid, gid } : null;
}

/** Basis-Umgebung für Kindprozesse: PATH, HOME, Locale. Keine Secrets. */
export function baseEnv(home: string): Record<string, string> {
  return {
    PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
    HOME: home,
    LANG: "C.UTF-8",
    CI: "1",
    NEXT_TELEMETRY_DISABLED: "1",
    npm_config_update_notifier: "false",
    npm_config_fund: "false",
    npm_config_audit: "false",
  };
}

export function run(command: string, args: readonly string[], options: ExecOptions): Promise<ExecResult> {
  return new Promise((resolve) => {
    const user = options.sandboxed ? buildUser() : null;
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: { ...baseEnv(options.cwd), ...(options.env ?? {}) },
      stdio: ["ignore", "pipe", "pipe"],
      ...(user ?? {}),
    });
    let output = "";
    let timedOut = false;
    const append = (chunk: Buffer) => {
      const textChunk = chunk.toString("utf8");
      output = (output + textChunk).slice(-MAX_OUTPUT);
      options.onOutput?.(textChunk);
    };
    child.stdout.on("data", append);
    child.stderr.on("data", append);
    const timer = options.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          child.kill("SIGKILL");
        }, options.timeoutMs)
      : null;
    child.on("error", (error) => {
      output += `\n${error.message}`;
    });
    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      resolve({ code, output, timedOut });
    });
  });
}

/** Letzte Zeilen eines Logs (für Fehlermeldungen an WP/Chat). */
export function tail(output: string, lines = 40, maxChars = 6000): string {
  return output.split("\n").slice(-lines).join("\n").slice(-maxChars);
}
