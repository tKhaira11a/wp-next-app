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

import { test } from "node:test";
import assert from "node:assert/strict";
import { checkImport } from "../src/analyze.ts";
import { normalizePackages, packageKey, validatePackage, withPackages } from "../src/packages.ts";

test("Freigaben: nur exakte Versionen und gültige Namen", () => {
  assert.equal(validatePackage({ name: "date-fns", version: "4.1.0" }), null);
  assert.equal(validatePackage({ name: "@scope/pkg", version: "1.0.0-beta.2" }), null);
  assert.match(String(validatePackage({ name: "date-fns", version: "^4.1.0" })), /exakte Version/);
  assert.match(String(validatePackage({ name: "date-fns", version: "latest" })), /exakte Version/);
  assert.match(String(validatePackage({ name: "../evil", version: "1.0.0" })), /Ungültiger Paketname/);
  assert.match(String(validatePackage({ name: "Foo", version: "1.0.0" })), /Ungültiger Paketname/);
  assert.match(String(validatePackage({ name: "git+https://x", version: "1.0.0" })), /Ungültiger Paketname/);
  assert.match(String(validatePackage(null)), /fehlen/);
});

test("Freigaben: Liste wird bereinigt, sortiert und erweitert die Allowlist", () => {
  const list = normalizePackages([
    { name: "zod", version: "3.23.8" },
    { name: "date-fns", version: "4.1.0" },
    { name: "date-fns", version: "4.1.0" },
    { name: "bad", version: "*" },
    "kein-objekt",
  ]);
  assert.deepEqual(list, [{ name: "date-fns", version: "4.1.0" }, { name: "zod", version: "3.23.8" }]);
  assert.equal(packageKey(list), "date-fns@4.1.0 zod@3.23.8");
  assert.deepEqual(normalizePackages("x"), []);
  const allow = withPackages({ packages: ["react"], localPrefixes: [] }, list);
  assert.equal(checkImport("date-fns/format", allow), null);
  assert.equal(checkImport("react", allow), null);
  assert.match(String(checkImport("lodash", allow)), /nicht freigegeben/);
});
