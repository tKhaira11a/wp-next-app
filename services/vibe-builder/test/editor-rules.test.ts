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
import ts from "typescript";
import { checkEditorScript, checkEditorStyle, EDITOR_RULES } from "../src/editor-rules.ts";

const rules = (code: string) => checkEditorScript(ts.createSourceFile("edit.js", code, ts.ScriptTarget.Latest, true, ts.ScriptKind.JSX)).map((h) => h.rule);

test("Editor-Regeln: verbotene Muster werden erkannt", () => {
  const cases: Array<[string, string]> = [
    ["eval('x')", "editor-eval"],
    ["new Function('return 1')()", "editor-eval"],
    ["window['ev' + 'al']('x')", "editor-global-index"],
    ["setTimeout('alert(1)', 10)", "editor-eval"],
    ["fetch('/wp-json/wp/v2/users')", "editor-network"],
    ["window.fetch('/x')", "editor-network"],
    ["new XMLHttpRequest()", "editor-network"],
    ["new WebSocket('wss://x.example')", "editor-network"],
    ["navigator.sendBeacon('/x', data)", "editor-network"],
    ["new Worker('w.js')", "editor-network"],
    ["apiFetch({ url: target })", "editor-apifetch-url"],
    ["import(name)", "editor-dynamic-import"],
    ["new URL('x', import.meta.url)", "editor-import-meta"],
    ["const s = document.createElement('script')", "editor-script-element"],
    ["document.createElement(tag)", "editor-script-element"],
    ["el.innerHTML = value", "editor-html-injection"],
    ["el.insertAdjacentHTML('beforeend', html)", "editor-html-injection"],
    ["document.write(x)", "editor-html-injection"],
    ["const a = <div dangerouslySetInnerHTML={{ __html: x }} />", "editor-html-injection"],
    ["import { RawHTML } from '@wordpress/element'", "editor-html-injection"],
    ["img.setAttribute('onerror', code)", "editor-attribute"],
    ["frame.srcdoc = html", "editor-attribute"],
    ["window.location = '/wp-admin/user-new.php'", "editor-navigation"],
    ["location.href = target", "editor-navigation"],
    ["window.open(link)", "editor-navigation"],
    ["const logo = 'https://evil.example/x.png'", "editor-foreign-url"],
    ["const a = <a href=\"//evil.example\">x</a>", "editor-foreign-url"],
  ];
  for (const [code, rule] of cases) assert.ok(rules(code).includes(rule), `${code} → ${rule}, ist: ${JSON.stringify(rules(code))}`);
});

test("Editor-Regeln: normaler Block-Code bleibt erlaubt", () => {
  const code = `
import apiFetch from '@wordpress/api-fetch';
import { useDispatch } from '@wordpress/data';
const fetchItems = () => apiFetch({ path: '/wp/v2/skill_bubble?per_page=100' });
export default function Edit({ attributes, setAttributes }) {
  const { saveEntityRecord } = useDispatch('core');
  const ns = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const timer = setTimeout(() => setAttributes({ ready: true }), 100);
  const open = () => setAttributes({ isOpen: true });
  el.textContent = attributes.title;
  return <div className="np-skill" onClick={open}>{attributes.title}</div>;
}`;
  assert.deepEqual(rules(code), []);
});

test("Editor-Regeln: Styles nur ohne fremde Hosts", () => {
  assert.deepEqual(checkEditorStyle(".a { background: url('../img/x.png'); }"), []);
  assert.deepEqual(checkEditorStyle("/* https://example.com */ .a { color: red; }"), []);
  assert.equal(checkEditorStyle("@import url('https://fonts.example.com/css');")[0]?.rule, "editor-foreign-url");
  assert.equal(checkEditorStyle(".a { src: url(//cdn.example.com/f.woff2); }")[0]?.rule, "editor-foreign-url");
});

test("Editor-Regeln: jede Regel hat Begründung", () => {
  for (const rule of EDITOR_RULES) assert.ok(rule.id.startsWith("editor-") && rule.forbids && rule.reason, rule.id);
});
