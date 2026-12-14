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
 * Render-Regressionstest: Die Snapshots unter tests/render/__snapshots__/ wurden
 * mit den handgeschriebenen Factory-Einträgen VOR der Manifest-Migration erzeugt.
 * Die migrierten (generierten) Einträge müssen exakt dasselbe Markup liefern.
 * Hero ist neu (Manifest-Komponente mit Standard-Mapper); sein Snapshot sichert die Prop-Zuordnung.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { resolveFixture } from "./fixtures";

vi.mock("@/utils/fetchGraphQL", () => ({
  fetchGraphQL: vi.fn(async (query: string, variables?: { id?: string }) => resolveFixture(query, variables)),
}));

const cases: Array<[string, string]> = [
  ["Carousel", "10"],
  ["Progress", "20"],
  ["TimelineContainer", "30"],
  ["Hero", "40"],
];

describe("componentFactoryMap – Render-Regression", () => {
  it.each(cases)("%s rendert unverändert", async (key, id) => {
    const { componentFactoryMap } = await import("@/utils/ComponentFactoryMap");
    const factory = componentFactoryMap[key];
    expect(factory, `Factory ${key} fehlt`).toBeTypeOf("function");
    const html = renderToStaticMarkup(await factory(id));
    await expect(html).toMatchFileSnapshot(`./__snapshots__/${key}.html`);
  });
});
