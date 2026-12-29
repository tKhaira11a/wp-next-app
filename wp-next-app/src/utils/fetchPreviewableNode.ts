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

import { draftMode } from "next/headers";
import { fetchGraphQL } from "@/utils/fetchGraphQL";

/**
 * Lädt eine Seite oder einen Beitrag per DATABASE_ID für die Templates.
 *
 * Im Draft Mode setzt fetchGraphQL `preview: true`, die Queries fragen dann mit
 * `asPreview: true`. WPGraphQL liefert dafür die neueste Revision des Posts, und die darf
 * nur lesen, wer den Post bearbeiten darf. Der App-User (Rolle nextpress_frontend) darf das
 * bei veröffentlichten Seiten anderer Autoren nicht, nach Ablauf des Vorschau-Cookies
 * fehlt die Anmeldung ganz. Ergebnis wäre `null` für jede Seite mit Revision (z. B. alle
 * Seiten, die über ein Changeset des Vibe-Coders übernommen wurden), obwohl die Seite live ist.
 *
 * Deshalb: Ist der Knoten mit Vorschau `null`, wird ohne Vorschau erneut abgefragt.
 * Entwürfe bleiben so sichtbar, weil die Anmeldung (wp_jwt) erhalten bleibt.
 * Bleibt das Ergebnis leer, gibt es ein Server-Log mit ID und Slug und `null`.
 */
export async function fetchPreviewableNode<TNode, TField extends string = string>(
  query: string,
  field: TField,
  node: { databaseId?: number | string | null; uri?: string | null },
): Promise<TNode | null> {
  const id = node.databaseId;
  if (id === undefined || id === null || id === "") {
    console.error(`[nextpress] ${field}: keine databaseId (Slug ${node.uri ?? "?"})`);
    return null;
  }

  const data = await fetchGraphQL<Record<TField, TNode | null>>(query, { id });
  if (data?.[field]) return data[field];

  const { isEnabled: preview } = await draftMode();
  if (preview) {
    // Variablen nach `preview` in fetchGraphQL, daher überschreibt dieser Wert den Draft Mode.
    const live = await fetchGraphQL<Record<TField, TNode | null>>(query, { id, preview: false });
    if (live?.[field]) return live[field];
  }

  console.error(
    `[nextpress] ${field} nicht ladbar: databaseId ${id}, Slug ${node.uri ?? "?"}, Draft Mode ${preview ? "an" : "aus"}`,
  );
  return null;
}
