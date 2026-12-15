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
import { analyze, ensureUseClient, checkImport, type Allowlist } from "../src/analyze.ts";
import { normalizeSources, SourceError, type NormalizedFile } from "../src/sources.ts";

const allow: Allowlist = { packages: ["react", "framer-motion", "lucide-react", "next/image"], localPrefixes: ["@/lib/utils", "@/components/ui/"] };
const f = (path: string, code: string): NormalizedFile => ({ path, data: Buffer.from(code, "utf8") });
const b64 = (s: string) => Buffer.from(s).toString("base64");

const PRICING = `
import { motion } from "framer-motion";
import { cn } from "@/lib/utils";
import { Row } from "./parts/Row";
import "./pricing.css";

export interface PricingTableProps {
  /** Überschrift über der Tabelle */
  title: string;
  subtitle?: string;
  price?: number;
  highlighted?: boolean;
  variant?: "light" | "dark";
  ctaUrl?: string;
  backgroundImage?: string;
  features?: string[];
}

export default function PricingTable({ title, subtitle = "Monatlich kündbar", price = 19, highlighted = false, variant = "light", ctaUrl = "#", features = [] }: PricingTableProps) {
  return <motion.section className={cn("np-pricing", variant)}><h2>{title}</h2><Row label={subtitle} /></motion.section>;
}
`;
const ROW = `export function Row({ label }: { label: string }) { return <div>{label}</div>; }`;

test("Einstiegskomponente, Props und Feldvorschläge", () => {
  const result = analyze([f("PricingTable.tsx", PRICING), f("parts/Row.tsx", ROW), f("pricing.css", ".np-pricing{}")], allow);
  assert.equal(result.ok, true, JSON.stringify(result.violations));
  assert.equal(result.entry?.file, "PricingTable.tsx");
  assert.equal(result.entry?.export, "default");
  assert.equal(result.entry?.name, "PricingTable");
  const props = Object.fromEntries(result.entry!.props.map((p) => [p.name, p]));
  assert.deepEqual(props.title!.field, { type: "string" });
  assert.equal(props.title!.optional, false);
  assert.equal(props.title!.doc, "Überschrift über der Tabelle");
  assert.deepEqual(props.subtitle!.field, { type: "text" });
  assert.equal(props.subtitle!.default, "Monatlich kündbar");
  assert.deepEqual(props.price!.field, { type: "number" });
  assert.deepEqual(props.variant!.field, { type: "enum", options: ["light", "dark"] });
  assert.deepEqual(props.ctaUrl!.field, { type: "url" });
  assert.deepEqual(props.backgroundImage!.field, { type: "media" });
  assert.equal(props.features!.field, null);
  assert.deepEqual(result.imports.packages, ["framer-motion"]);
  assert.ok(result.notes.some((n) => n.includes("features")));
});

test("verbotene Importe und APIs werden mit Zeile gemeldet", () => {
  const code = `import fs from "node:fs";
import axios from "axios";
import { headers } from "next/headers";
import secret from "@/lib/preview/security";
export default function Bad() {
  const key = process.env.HEADLESS_SECRET;
  fetch("http://wp-next-wordpress/");
  window.fetch("/x");
  const mod = import("./x");
  eval("1");
  window[key] = 1;
  return <div dangerouslySetInnerHTML={{ __html: key }} />;
}`;
  const result = analyze([f("Bad.tsx", code)], allow);
  assert.equal(result.ok, false);
  const rules = result.violations.map((v) => `${v.rule}:${v.line}`);
  for (const expected of ["import:1", "import:2", "import:3", "import:4", "forbidden-process:6", "forbidden-fetch:7", "forbidden-fetch:8", "dynamic-import:9", "forbidden-eval:10", "global-index:11", "dangerous-html:12"]) {
    assert.ok(rules.includes(expected), `${expected} fehlt in ${rules.join(", ")}`);
  }
});

test("harmlose Namen sind keine Verstöße", () => {
  const code = `"use client";
import { useState } from "react";
type Props = { onFetch?: Function; fetch?: boolean };
export function Ok({ fetch: shouldLoad = false }: Props) {
  const [open, setOpen] = useState(false);
  const api = { fetch: 1 };
  return <button onClick={() => setOpen(!open)}>{String(api.fetch)}{String(shouldLoad)}</button>;
}`;
  const result = analyze([f("Ok.tsx", code)], allow);
  assert.deepEqual(result.violations, []);
  assert.equal(result.entry?.export, "Ok");
});

test("use server, require und fehlende relative Datei", () => {
  const result = analyze([f("A.tsx", `"use server";\nconst x = require("react");\nimport { B } from "./B";\nexport default function A() { return <p/>; }`)], allow);
  const rules = result.violations.map((v) => v.rule);
  assert.ok(rules.includes("use-server"));
  assert.ok(rules.includes("forbidden-require"));
  assert.ok(rules.includes("import-missing"));
});

test("Pflicht-Prop ohne Feldtyp ist ein Fehler", () => {
  const result = analyze([f("L.tsx", "export default function L({ items }: { items: string[] }) { return <ul/>; }")], allow);
  assert.equal(result.ok, false);
  assert.ok(result.violations.some((v) => v.rule === "prop-unsupported"));
});

test("use client wird bei Hooks ergänzt", () => {
  const out = ensureUseClient(f("C.tsx", "import { useState } from 'react';\nexport default function C(){ const [a]=useState(1); return <p>{a}</p>; }"));
  assert.match(out.data.toString(), /^"use client";\n/);
  const plain = ensureUseClient(f("P.tsx", "export default function P(){ return <p/>; }"));
  assert.doesNotMatch(plain.data.toString(), /use client/);
});

test("checkImport: Unterpfade, Scopes, Node-Builtins", () => {
  assert.equal(checkImport("framer-motion/dom", allow), null);
  assert.equal(checkImport("@/components/ui/button", allow), null);
  assert.match(checkImport("@/utils/helper", allow)!, /Interner Import/);
  assert.match(checkImport("child_process", allow)!, /Node-Modul/);
  assert.match(checkImport("next/server", allow)!, /nicht freigegeben/);
});

test("Quellen: Zip-Slip, Endungen, gemeinsamer Wurzelordner, Beilagen", () => {
  assert.throws(() => normalizeSources([{ path: "../evil.tsx", content: b64("x") }]), SourceError);
  assert.throws(() => normalizeSources([{ path: "/etc/passwd.js", content: b64("x") }]), SourceError);
  assert.throws(() => normalizeSources([{ path: "a\\b.tsx", content: b64("x") }]), SourceError);
  assert.throws(() => normalizeSources([{ path: "run.sh", content: b64("x") }]), /Dateityp/);
  assert.throws(() => normalizeSources([{ path: "a.php", content: b64("x") }]), /Dateityp/);
  assert.throws(() => normalizeSources([{ path: "a.tsx", content: "%%%" }]), /base64/);
  const { files, ignored } = normalizeSources([
    { path: "export/Card.tsx", content: b64("x") },
    { path: "export/img/logo.png", content: b64("png") },
    { path: "export/package.json", content: b64("{}") },
    { path: "__MACOSX/export/._Card.tsx", content: b64("") },
  ]);
  assert.deepEqual(files.map((x) => x.path), ["Card.tsx", "img/logo.png"]);
  assert.equal(ignored.length, 2);
});
