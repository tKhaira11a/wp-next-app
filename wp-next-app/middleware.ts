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

import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

/**
 * Weiterleitungen aus dem WordPress-Plugin "Redirection" anwenden.
 *
 * Lag bis M1 unter src/middleware.ts und war dort wirkungslos (das App-Verzeichnis liegt im
 * Projekt-Root, Next.js erwartet die Middleware daneben). Fehler beim Abruf dürfen eine Seite
 * nie blockieren: dann wird die Anfrage unverändert durchgereicht.
 */
interface RedirectionItem {
  url: string;
  action_code: number;
  action_data?: { url?: string };
}

const LOOKUP_TIMEOUT_MS = 1500;

export async function middleware(request: NextRequest) {
  const user = process.env.WP_USER;
  const password = process.env.WP_APP_PASS;
  const wordpressUrl = process.env.NEXT_PUBLIC_WORDPRESS_API_URL;
  if (!user || !password || !wordpressUrl) return NextResponse.next();

  const path = request.nextUrl.pathname.replace(/\/$/, "") || "/";

  try {
    const lookup = new URL("/wp-json/redirection/v1/redirect/", wordpressUrl);
    lookup.searchParams.set("filterBy[url-match]", "plain");
    lookup.searchParams.set("filterBy[url]", path);

    const response = await fetch(lookup, {
      headers: { Authorization: `Basic ${btoa(`${user}:${password}`)}` },
      signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
      next: { revalidate: 60 },
    });
    if (!response.ok) return NextResponse.next();

    const data = (await response.json()) as { items?: RedirectionItem[] };
    const redirect = data.items?.find((item) => item.url === path);
    const target = redirect?.action_data?.url;
    if (!redirect || !target) return NextResponse.next();

    const base = process.env.NEXT_PUBLIC_BASE_URL ?? request.nextUrl.origin;
    return NextResponse.redirect(new URL(target, base), {
      status: redirect.action_code === 301 ? 308 : 307,
    });
  } catch {
    return NextResponse.next();
  }
}

export const config = {
  // Keine API-Routen, keine Build-Assets, keine Dateien mit Endung.
  matcher: ["/((?!api/|_next/|favicon\\.ico|robots\\.txt|sitemap\\.xml|.*\\.[a-zA-Z0-9]+$).*)"],
};
