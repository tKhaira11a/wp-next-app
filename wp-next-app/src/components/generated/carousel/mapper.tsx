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

import { cn } from "@/lib/utils";
import { Carousel } from "@/components/ui/Carousel";
import { getFontSizeFromAttributes, getTextColorFromAttributes } from "@/utils/helper";
import type { ManifestMapper } from "@/lib/nextpress/runtime";
import type { SlideData } from "@/types/content";

/** Carousel: Kinder (Carousel Slide) → SlideData. Farbe/Schriftgröße erben vom Carousel. */
const mapper: ManifestMapper = (ctx) => {
  const slides: SlideData[] = ctx.children.map((slide) => ({
    title: slide.raw.label as string,
    button: slide.raw.buttonLabel as string,
    src: slide.raw.background as string,
    textColor: getTextColorFromAttributes(slide.attributes) ?? getTextColorFromAttributes(ctx.attributes),
    fontSize: getFontSizeFromAttributes(slide.attributes) ?? getFontSizeFromAttributes(ctx.attributes),
  }));

  return (
    <div style={ctx.styles} className={cn("np-component np-component--carousel overflow-x-clip", ctx.attributes.className)}>
      <Carousel initialIndex={ctx.raw.initialIndex as number} slides={slides} />
    </div>
  );
};

export default mapper;
