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
"use client";

import { gsap } from "gsap";
import type { KartenDaten } from "@/types/sections/Karten";
import { Reihe } from "@/components/parts/Reihe";
import { cn } from "../../../utils/cn";
import { useStapel } from "../hooks/useStapel";
import Einblenden from "../animation/Einblenden";

export default function KartenStapel({ daten }: { daten: KartenDaten }) {
  const anzahl: number = daten.titel;
  useStapel();
  gsap.to(".x", { opacity: 1 });
  return (
    <Einblenden>
      <Reihe className={cn("a")}>{anzahl}</Reihe>
    </Einblenden>
  );
}
