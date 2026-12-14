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
 * Hero: schlichter Seitenkopf.
 * BEM-Klassen (np-hero, np-hero__*) sind stabile Ansatzpunkte für Custom CSS.
 */
export interface HeroProps {
  headline?: string;
  text?: string;
  imageUrl?: string;
  imageAlt?: string;
  ctaLabel?: string;
  ctaUrl?: string;
  align?: "left" | "center";
}

export function Hero({ headline = "", text = "", imageUrl = "", imageAlt = "", ctaLabel = "", ctaUrl = "", align = "center" }: HeroProps) {
  const centered = align !== "left";
  return (
    <section
      className={
        "np-hero np-hero--" + (centered ? "center" : "left") +
        " relative w-full px-6 py-20 md:py-28 " + (centered ? "text-center" : "text-left")
      }
    >
      <div className={"np-hero__inner mx-auto max-w-5xl flex flex-col gap-6 " + (centered ? "items-center" : "items-start")}>
        {headline && (
          <h1 className="np-hero__headline text-4xl md:text-6xl font-bold tracking-tight">{headline}</h1>
        )}
        {text && <p className="np-hero__text max-w-2xl text-lg md:text-xl opacity-80 whitespace-pre-line">{text}</p>}
        {ctaLabel && ctaUrl && (
          <a
            href={ctaUrl}
            className="np-hero__cta inline-block rounded-full px-6 py-3 font-semibold bg-neutral-900 text-white dark:bg-white dark:text-neutral-900 transition-opacity hover:opacity-90"
          >
            {ctaLabel}
          </a>
        )}
        {imageUrl && (
          <div className="np-hero__media relative mt-6 w-full aspect-[16/9] overflow-hidden rounded-2xl">
            {/* eslint-disable-next-line @next/next/no-img-element -- Medien-URLs kommen aus der WP-Mediathek (beliebiger Host) */}
            <img src={imageUrl} alt={imageAlt} loading="lazy" className="np-hero__image absolute inset-0 h-full w-full object-cover" />
          </div>
        )}
      </div>
    </section>
  );
}
