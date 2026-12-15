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
 * Erlaubte Bild-Hosts für next/image: der WordPress-Host plus optional weitere,
 * kommasepariert in NEXT_IMAGE_REMOTE_HOSTS (z. B. "cdn.example.com,img.example.org").
 */
const imageHosts = [
  process.env.NEXT_PUBLIC_WORDPRESS_API_HOSTNAME,
  ...(process.env.NEXT_IMAGE_REMOTE_HOSTS ?? "").split(","),
]
  .map((host) => host?.trim())
  .filter(Boolean);

/**
 * Wer die Seiten in einem iframe einbetten darf (Live-Vorschau im WP-Admin, ADR-7).
 * CSP_FRAME_ANCESTORS: Origins, mit Leerzeichen oder Komma getrennt; nur http(s)-Origins
 * werden übernommen. Ohne Angabe nur 'self'.
 */
const frameAncestors = [
  "'self'",
  ...(process.env.CSP_FRAME_ANCESTORS ?? "")
    .split(/[\s,]+/)
    .map((value) => {
      try {
        const url = new URL(value);
        return /^https?:$/.test(url.protocol) ? url.origin : null;
      } catch {
        return null;
      }
    })
    .filter(Boolean),
];

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Standalone-Server: ein Release ist ein Verzeichnis mit server.js, .next/static und public,
  // das der Release-Runner ohne Neustart des Containers umschalten kann (ADR-4).
  output: "standalone",
  trailingSlash: true,
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: `frame-ancestors ${[...new Set(frameAncestors)].join(" ")}` },
        ],
      },
    ];
  },
  images: {
    remotePatterns: [...new Set(imageHosts)].flatMap((hostname) => [
      { protocol: "http", hostname },
      { protocol: "https", hostname },
    ]),
  },
};

module.exports = nextConfig;
