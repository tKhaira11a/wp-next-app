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
import { Timeline } from "@/components/ui/timeline";
import type { ManifestMapper } from "@/lib/nextpress/runtime";
import type { TimelineEntry } from "@/types/content";

/** Timeline: jedes Kind (Timeline Item) liefert Titel + gerenderten InnerBlocks-Inhalt. */
const mapper: ManifestMapper = (ctx) => {
  const items: TimelineEntry[] = ctx.children.map((item) => ({
    title: item.raw.itemTitle as string,
    content: (
      <div
        className={cn(
          ctx.attributes.className,
          "np-timeline-item__content w-full overflow-hidden relative h-full rounded-2xl p-10 text-xl md:text-4xl font-bold text-white bg-gradient-to-br from-purple-700 to-violet-900",
        )}
      >
        {item.innerContent}
      </div>
    ),
  }));

  return (
    <div style={ctx.styles} className={cn("np-component np-component--timeline-container relative w-full overflow-clip", ctx.attributes.className)}>
      <Timeline data={items} />
    </div>
  );
};

export default mapper;
