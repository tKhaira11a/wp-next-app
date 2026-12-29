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

import dayjs from "dayjs";
import "dayjs/locale/de";
import { cn } from "@/lib/utils";
import muster from "./assets/muster.svg";

/** Ein Eintrag, wie ihn der Standard-Mapper aus den Kind-Blöcken baut (Felder aus dem Manifest). */
export interface FeatureEintrag {
  titel?: string;
  text?: string;
  /** Bild-URL aus der Mediathek (Feldtyp media) */
  bild?: string;
}

export interface FeatureListeProps {
  titel?: string;
  intro?: string;
  /** ISO-Datum (JJJJ-MM-TT), optional */
  stand?: string;
  eintraege?: FeatureEintrag[];
}

/** WP → Next: Datumsfeld (Text) als deutsches Datum, leer oder ungültig → null. */
export function formatStand(value?: string): string | null {
  if (!value) return null;
  const date = dayjs(value);
  return date.isValid() ? date.locale("de").format("D. MMMM YYYY") : null;
}

export default function FeatureListe({ titel = "Was wir bieten", intro = "", stand = "", eintraege = [] }: FeatureListeProps) {
  const standText = formatStand(stand);
  const sichtbar = eintraege.filter((eintrag) => (eintrag.titel ?? "").trim() !== "");
  return (
    <section className="np-feature-liste relative overflow-hidden rounded-xl border border-border bg-card px-6 py-12 text-card-foreground md:px-10">
      <div
        aria-hidden="true"
        className="np-feature-liste__muster pointer-events-none absolute inset-0 text-primary-500 opacity-20"
        style={{ backgroundImage: `url(${(muster as { src: string }).src})` }}
      />
      <header className="relative mx-auto mb-10 max-w-2xl text-center">
        <h2 className="np-feature-liste__titel text-3xl font-semibold tracking-tight md:text-4xl">{titel}</h2>
        {intro && <p className="np-feature-liste__intro mt-3 text-muted-foreground">{intro}</p>}
        {standText && <p className="np-feature-liste__stand mt-2 text-sm text-muted-foreground">Stand: {standText}</p>}
      </header>
      <ul className={cn("relative grid gap-6", sichtbar.length > 2 ? "md:grid-cols-3" : "md:grid-cols-2")}>
        {sichtbar.map((eintrag, index) => (
          <li key={`${index}-${eintrag.titel}`} className="np-feature-liste__eintrag rounded-lg border border-border bg-background p-6 shadow-sm">
            {eintrag.bild && (
              // Bild-URL aus der Mediathek (Größe unbekannt), daher <img> statt next/image
              <img src={eintrag.bild} alt="" className="np-feature-liste__bild mb-4 aspect-video w-full rounded-md object-cover" loading="lazy" />
            )}
            <h3 className="np-feature-liste__eintrag-titel text-lg font-medium">{eintrag.titel}</h3>
            {eintrag.text && <p className="np-feature-liste__eintrag-text mt-2 text-sm text-muted-foreground">{eintrag.text}</p>}
          </li>
        ))}
      </ul>
    </section>
  );
}
