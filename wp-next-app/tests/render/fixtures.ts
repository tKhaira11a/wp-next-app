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
 * GraphQL-Antworten, wie WP sie für die CPT-Queries liefert.
 * Schlüssel: GraphQL-Root-Feld → DATABASE_ID → Knoten.
 */
const attrs = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({ cptId: 0, instanceId: "x", className: "custom-class", style: { css: "margin-top: 4px;" }, ...extra });

export const graphqlFixtures: Record<string, Record<string, Record<string, unknown>>> = {
  carousel: {
    "10": { slideIds: "[11,12,null]", initialIndex: 1, attributes: attrs({ textColor: "vivid-red" }) },
  },
  carouselSlide: {
    "11": { label: "Erster Slide", buttonLabel: "Mehr", background: "https://example.com/a.jpg", attributes: attrs() },
    "12": { label: "Zweiter Slide", buttonLabel: "Los", background: "https://example.com/b.jpg", attributes: attrs({ fontSize: "large" }) },
  },
  progress: {
    "20": { value: "42", attributes: attrs() },
  },
  hero: {
    "40": {
      headline: "Über uns",
      text: "Seit 2019 bauen wir Websites.",
      image: "https://example.com/team.jpg",
      imageAlt: "Das Team",
      ctaLabel: "Kontakt",
      ctaUrl: "/kontakt/",
      align: "left",
      attributes: attrs(),
    },
  },
  timelineContainer: {
    "30": { itemIds: "[31,32]", attributes: attrs() },
  },
  timelineItem: {
    "31": { itemTitle: "2024", childContent: "<p>Gründung</p>", childIds: "[null]", attributes: attrs() },
    "32": { itemTitle: "2025", childContent: "\n<p>Wachstum</p>\n[$Progress:20]\n", childIds: "[20]", attributes: attrs() },
  },
};

export function resolveFixture(query: string, variables?: { id?: string | number }) {
  const field = Object.keys(graphqlFixtures).find((f) => new RegExp(`\\b${f}\\s*\\(`).test(query));
  if (!field) {
    throw new Error("Keine Fixture für Query: " + query.slice(0, 120));
  }
  const node = graphqlFixtures[field][String(variables?.id)];
  if (!node) {
    throw new Error(`Keine Fixture für ${field}#${variables?.id}`);
  }
  return { [field]: node };
}
