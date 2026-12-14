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

import { cache } from "react";
import theme from "@/config/theme.json";
import { fetchGraphQL } from "@/utils/fetchGraphQL";

/** Design-Tokens (Farbpalette, Schriftgrößen) wie in WordPress gespeichert (E-4). */
export interface ThemeTokens {
  palette: { slug: string; name?: string; color: string }[];
  fontSizes: { slug: string; name?: string; size: string }[];
}

/** Fallback (Build-Zeit): src/config/theme.json */
export const defaultTokens: ThemeTokens = {
  palette: theme.settings.color.palette,
  fontSizes: theme.settings.typography.fontSizes,
};

let currentTokens: ThemeTokens = defaultTokens;

export function getThemeTokens(): ThemeTokens {
  return currentTokens;
}

/** WP liefert JSON als String; nur gültige Einträge übernehmen. */
export function mapThemeSettings(raw: string | null | undefined): ThemeTokens | null {
  if (!raw) return null;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  const value = data as { palette?: unknown; fontSizes?: unknown };
  const palette = Array.isArray(value.palette)
    ? value.palette.filter(
        (e): e is ThemeTokens["palette"][number] =>
          !!e && typeof e.slug === "string" && typeof e.color === "string",
      )
    : [];
  const fontSizes = Array.isArray(value.fontSizes)
    ? value.fontSizes.filter(
        (e): e is ThemeTokens["fontSizes"][number] =>
          !!e && typeof e.slug === "string" && typeof e.size === "string",
      )
    : [];
  if (!palette.length && !fontSizes.length) return null;
  return {
    palette: palette.length ? palette : defaultTokens.palette,
    fontSizes: fontSizes.length ? fontSizes : defaultTokens.fontSizes,
  };
}

/**
 * Lädt die Tokens zur Laufzeit aus WordPress (Cache-Tag "wordpress", also mit jedem
 * Revalidate aktuell), einmal pro Request (React cache). Ohne Antwort (z. B. Plugin inaktiv) bleibt theme.json aktiv.
 */
export const loadThemeSettings = cache(async (): Promise<ThemeTokens> => {
  try {
    const data = await fetchGraphQL<{ nextpressThemeSettings?: string | null }>(
      "query NextpressThemeSettings { nextpressThemeSettings }",
    );
    currentTokens = mapThemeSettings(data?.nextpressThemeSettings) ?? defaultTokens;
  } catch {
    currentTokens = defaultTokens;
  }
  return currentTokens;
});
