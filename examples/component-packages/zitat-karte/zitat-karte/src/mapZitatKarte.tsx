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

import ZitatKarte, { type ZitatAkzent } from "./ZitatKarte";

/** Rohdaten des CPT aus WPGraphQL (Feld-Keys in camelCase). */
interface ZitatKarteRaw {
  zitatText?: unknown;
  zitatAutor?: unknown;
  zitatRolle?: unknown;
  autorBild?: unknown;
  akzent?: unknown;
}

/** Ausschnitt des Render-Kontexts, den das System dem Mapper übergibt (SPEC §3.4). */
interface MapperContext {
  raw: Record<string, unknown>;
  attributes: { className?: string };
  styles: React.CSSProperties;
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");

/** WP → Next: Rohfelder in Props, unbekannter Akzent fällt auf "primary" zurück. */
export function mapZitatKarteRaw(raw: ZitatKarteRaw) {
  const akzent: ZitatAkzent = raw.akzent === "muted" ? "muted" : "primary";
  return { zitat: text(raw.zitatText), autor: text(raw.zitatAutor), rolle: text(raw.zitatRolle), bild: text(raw.autorBild), akzent };
}

export default function mapZitatKarte(ctx: MapperContext) {
  return (
    <div className="np-component np-component--zitat-karte" style={ctx.styles}>
      <ZitatKarte {...mapZitatKarteRaw(ctx.raw as ZitatKarteRaw)} className={ctx.attributes.className} />
    </div>
  );
}
