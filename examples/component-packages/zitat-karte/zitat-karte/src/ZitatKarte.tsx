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

import Image from "next/image";
import { cn } from "@/lib/utils";
import anfuehrung from "./assets/anfuehrung.svg";

export type ZitatAkzent = "primary" | "muted";

export interface ZitatKarteProps {
  zitat?: string;
  autor?: string;
  rolle?: string;
  /** Bild-URL aus der Mediathek (Feldtyp media) */
  bild?: string;
  akzent?: ZitatAkzent;
  className?: string;
}

export default function ZitatKarte({ zitat = "", autor = "", rolle = "", bild = "", akzent = "primary", className }: ZitatKarteProps) {
  if (!zitat.trim()) return null;
  return (
    <figure
      className={cn(
        "np-zitat-karte mx-auto max-w-3xl rounded-xl border p-8 shadow-sm md:p-10",
        akzent === "primary" ? "border-primary/30 bg-primary/5" : "border-border bg-muted",
        className,
      )}
    >
      <Image src={anfuehrung} alt="" width={40} height={40} className={cn("np-zitat-karte__zeichen mb-4", akzent === "primary" ? "opacity-80" : "opacity-40")} />
      <blockquote className="np-zitat-karte__text text-xl leading-relaxed text-foreground md:text-2xl">{zitat}</blockquote>
      {(autor || rolle) && (
        <figcaption className="np-zitat-karte__autor mt-6 flex items-center gap-4">
          {bild && (
            // Bild-URL aus der Mediathek (Größe unbekannt), daher <img> statt next/image
            <img src={bild} alt="" className="np-zitat-karte__bild size-12 rounded-full object-cover" loading="lazy" />
          )}
          <span>
            {autor && <span className="block font-medium text-foreground">{autor}</span>}
            {rolle && <span className="block text-sm text-muted-foreground">{rolle}</span>}
          </span>
        </figcaption>
      )}
    </figure>
  );
}
