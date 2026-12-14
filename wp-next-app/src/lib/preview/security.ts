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

/** Hilfsfunktionen für die Vorschau-Routen (app/api/preview, app/api/exit-preview). */

export const PREVIEW_COOKIE = "wp_jwt";

/** Nur Pfade innerhalb der Site zulassen ("/…", nicht "//host" oder "/\\host"). */
export function safeRedirectPath(path: string | null | undefined): string {
  if (!path || !path.startsWith("/") || path.startsWith("//") || path.startsWith("/\\")) return "/";
  if (/[\u0000-\u001f]/.test(path)) return "/";
  return path;
}

/** Vergleich in konstanter Zeit (verhindert Timing-Angriffe auf das Secret). */
export function secretsMatch(given: string | null | undefined, expected: string | undefined): boolean {
  if (!given || !expected) return false;
  const a = new TextEncoder().encode(given);
  const b = new TextEncoder().encode(expected);
  let diff = a.length ^ b.length;
  for (let i = 0; i < b.length; i++) diff |= (a[i] ?? 0) ^ b[i];
  return diff === 0;
}

/** Cookie-Optionen für das Vorschau-Token: nie per JavaScript lesbar. */
export function previewCookieOptions(baseUrl: string | undefined) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: (baseUrl ?? "").startsWith("https://"),
    path: "/",
    maxAge: 60 * 60,
  };
}
