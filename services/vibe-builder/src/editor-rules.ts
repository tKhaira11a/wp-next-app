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
 * Sicherheitsregeln für Editor-Code (Gutenberg-Block im Upload, auch nach AI-Anpassungen).
 *
 * Der Code läuft im WP-Admin im Browser jedes Redakteurs und Administrators, mit deren Rechten.
 * Er darf deshalb keinen Code nachladen oder ausführen, der nicht im Paket steht, nichts an
 * fremde Hosts senden und kein HTML ungeprüft ins Dokument schreiben. Anfragen an WordPress
 * selbst laufen über @wordpress/api-fetch bzw. core-data (nur mit path, nicht mit url).
 *
 * EDITOR_RULES ist die einzige Liste der Regeln: Prüfung, CLI und COMPONENT-PACKAGE-SPEC.md
 * (Test prüft, dass jede Regel dort steht) beziehen sich darauf.
 */

import ts from "typescript";

export interface RuleInfo {
  id: string;
  /** Was verboten ist (für Spec und Meldungen). */
  forbids: string;
  /** Warum. */
  reason: string;
}

export const EDITOR_RULES: readonly RuleInfo[] = [
  { id: "editor-eval", forbids: "eval(), new Function()/Function(), setTimeout/setInterval mit Text statt Funktion", reason: "führt beliebigen Text als Code aus, der nicht im Paket steht" },
  { id: "editor-network", forbids: "fetch, XMLHttpRequest, WebSocket, EventSource, navigator.sendBeacon, Worker/SharedWorker/serviceWorker, importScripts, RTCPeerConnection", reason: "Daten aus dem WP-Admin dürfen nicht an fremde Hosts gehen; WordPress erreicht der Code über @wordpress/api-fetch oder core-data" },
  { id: "editor-apifetch-url", forbids: "apiFetch({ url: … }) (nur path ist erlaubt)", reason: "mit url schickt apiFetch die Nonce des Users an eine beliebige Adresse" },
  { id: "editor-dynamic-import", forbids: "import()/require() mit variablem Pfad", reason: "lädt Code nach, der beim Bauen nicht geprüft wurde" },
  { id: "editor-import-meta", forbids: "import.meta", reason: "new URL(…, import.meta.url) bündelt beliebige Dateien" },
  { id: "editor-script-element", forbids: "document.createElement('script' | 'iframe' | 'frame' | 'object' | 'embed' | 'link' | 'base')", reason: "lädt fremden Code oder fremde Seiten ins Admin-Dokument" },
  { id: "editor-html-injection", forbids: "innerHTML/outerHTML zuweisen, insertAdjacentHTML, document.write/writeln, createContextualFragment, dangerouslySetInnerHTML, RawHTML", reason: "HTML aus Daten würde ungefiltert ausgeführt (XSS im Admin)" },
  { id: "editor-attribute", forbids: "setAttribute für src, href, srcdoc, action, formaction und on*-Handler; Eigenschaften srcdoc, action, formAction und on* per Zuweisung", reason: "so lassen sich Skripte, Formulare und Handler am Prüfer vorbei einschleusen" },
  { id: "editor-navigation", forbids: "location (auch window/document.location) zuweisen, location.assign/replace, window.open", reason: "leitet den eingeloggten User auf fremde Seiten um" },
  { id: "editor-global-index", forbids: "window[…], globalThis[…], self[…], document[…] mit berechnetem Schlüssel", reason: "umgeht die Prüfung der Namen oben" },
  { id: "editor-foreign-url", forbids: "absolute URLs (http://, https://, //host) in Code, JSX und Styles; Ausnahme: XML-Namensräume von w3.org", reason: "Code, Styles, Bilder und Schriften kommen nur aus dem Paket" },
];

const NETWORK = new Set(["fetch", "XMLHttpRequest", "WebSocket", "EventSource", "importScripts", "Worker", "SharedWorker", "RTCPeerConnection"]);
const GLOBALS = new Set(["window", "globalThis", "self", "document", "parent", "top", "frames"]);
const DANGEROUS_ELEMENTS = new Set(["script", "iframe", "frame", "object", "embed", "link", "base"]);
const URL_ATTRIBUTES = /^(src|href|srcdoc|action|formaction|xlink:href|on[a-z]+)$/i;
const URL_PROPERTIES = /^(srcdoc|action|formAction|on[a-z]+)$/;
const FOREIGN_URL = /(^|[^a-z0-9+.-])(https?:)?\/\/[a-z0-9-]+(\.[a-z0-9-]+)+/i;
const ALLOWED_URL = /^https?:\/\/www\.w3\.org\//i;

export interface RuleHit {
  line: number;
  rule: string;
  message: string;
}

function isGlobal(node: ts.Expression, name?: string): boolean {
  const target = ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && GLOBALS.has(node.expression.text) ? node.name : node;
  return ts.isIdentifier(target) && (name ? target.text === name : true);
}

/** Name eines globalen Zugriffs: fetch, window.fetch, globalThis.fetch → "fetch". */
function globalName(node: ts.Expression): string | null {
  if (ts.isIdentifier(node)) return node.text;
  if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && GLOBALS.has(node.expression.text)) return node.name.text;
  return null;
}

/** Ist der Bezeichner hier eine Eigenschaft/ein Schlüssel und kein Zugriff auf den globalen Wert? */
function isKey(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return !(ts.isIdentifier(parent.expression) && GLOBALS.has(parent.expression.text));
  if ((ts.isPropertyAssignment(parent) || ts.isPropertyDeclaration(parent) || ts.isMethodDeclaration(parent) || ts.isPropertySignature(parent)) && parent.name === node) return true;
  if (ts.isBindingElement(parent)) return parent.propertyName === node;
  if (ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent)) return true;
  return false;
}

function insideType(node: ts.Node): boolean {
  for (let current: ts.Node | undefined = node.parent; current; current = current.parent) {
    if (ts.isTypeNode(current) || ts.isInterfaceDeclaration(current) || ts.isTypeAliasDeclaration(current)) return true;
  }
  return false;
}

/** Ist der Bezeichner lokal deklariert (Parameter, Variable, Import)? Dann ist es kein globaler Zugriff. */
function declaredLocally(node: ts.Identifier, declared: ReadonlySet<string>): boolean {
  return declared.has(node.text);
}

function stringValue(node: ts.Node | undefined): string | null {
  if (!node) return null;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  return null;
}

function foreignUrl(value: string): boolean {
  const trimmed = value.trim();
  if (ALLOWED_URL.test(trimmed)) return false;
  return FOREIGN_URL.test(trimmed);
}

/** Sicherheitsprüfung eines Editor-Skripts (AST). */
export function checkEditorScript(source: ts.SourceFile): RuleHit[] {
  const hits: RuleHit[] = [];
  const lineOf = (node: ts.Node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
  const hit = (node: ts.Node, rule: string, message: string) => hits.push({ line: lineOf(node), rule, message });

  // Lokal deklarierte Namen (z. B. eine eigene Funktion "fetchItems" ist kein fetch, ein Parameter "open" kein window.open).
  const declared = new Set<string>();
  const collect = (node: ts.Node): void => {
    if ((ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) && node.name && ts.isIdentifier(node.name)) declared.add(node.name.text);
    if (ts.isBindingElement(node) && ts.isIdentifier(node.name)) declared.add(node.name.text);
    if (ts.isImportClause(node) && node.name) declared.add(node.name.text);
    if (ts.isImportSpecifier(node) || ts.isNamespaceImport(node)) declared.add(node.name.text);
    ts.forEachChild(node, collect);
  };
  collect(source);

  const visit = (node: ts.Node): void => {
    // eval, Function, Netzwerk als globale Werte
    if (ts.isIdentifier(node) && !isKey(node) && !insideType(node) && !declaredLocally(node, declared)) {
      if (node.text === "eval") hit(node, "editor-eval", "eval() ist im Editor-Code nicht erlaubt.");
      else if (node.text === "Function") hit(node, "editor-eval", "Function()/new Function() ist im Editor-Code nicht erlaubt.");
      else if (NETWORK.has(node.text)) hit(node, "editor-network", `${node.text} ist im Editor-Code nicht erlaubt (WordPress über @wordpress/api-fetch mit path erreichen).`);
    }
    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
      const owner = node.expression.text;
      const name = node.name.text;
      if (owner === "navigator" && (name === "sendBeacon" || name === "serviceWorker")) hit(node, "editor-network", `navigator.${name} ist im Editor-Code nicht erlaubt.`);
      if (GLOBALS.has(owner) && (name === "eval" || name === "Function")) hit(node, "editor-eval", `${owner}.${name} ist im Editor-Code nicht erlaubt.`);
      if (GLOBALS.has(owner) && NETWORK.has(name)) hit(node, "editor-network", `${owner}.${name} ist im Editor-Code nicht erlaubt.`);
    }

    // import()/require() mit variablem Pfad, import.meta
    if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === "require" && !declared.has("require")))) {
      const arg = node.arguments[0];
      if (!arg || !(ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg))) hit(node, "editor-dynamic-import", "require()/import() nur mit festem Pfad.");
    }
    if (ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.ImportKeyword) hit(node, "editor-import-meta", "import.meta ist im Editor-Code nicht erlaubt (new URL(…, import.meta.url) bündelt beliebige Dateien).");

    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const name = globalName(callee);
      // setTimeout("code") / setInterval(`code`)
      if (name && (name === "setTimeout" || name === "setInterval") && !(ts.isIdentifier(callee) && declared.has(callee.text))) {
        const first = node.arguments[0];
        if (first && (ts.isStringLiteral(first) || ts.isTemplateExpression(first) || ts.isNoSubstitutionTemplateLiteral(first) || ts.isBinaryExpression(first))) {
          hit(node, "editor-eval", `${name} mit Text führt Code aus; bitte eine Funktion übergeben.`);
        }
      }
      // apiFetch({ url })
      if (ts.isIdentifier(callee) && callee.text === "apiFetch") {
        const options = node.arguments[0];
        if (options && ts.isObjectLiteralExpression(options) && options.properties.some((p) => p.name && ts.isIdentifier(p.name) && p.name.text === "url")) {
          hit(node, "editor-apifetch-url", "apiFetch nur mit path (Pfad unter /wp-json), nicht mit url.");
        }
      }
      // document.createElement('script')
      if (ts.isPropertyAccessExpression(callee) && (callee.name.text === "createElement" || callee.name.text === "createElementNS")) {
        const tag = stringValue(callee.name.text === "createElement" ? node.arguments[0] : node.arguments[1]);
        if (tag === null) hit(node, "editor-script-element", `${callee.name.text} nur mit festem Tag-Namen.`);
        else if (DANGEROUS_ELEMENTS.has(tag.toLowerCase())) hit(node, "editor-script-element", `<${tag}>-Elemente dürfen im Editor-Code nicht erzeugt werden.`);
      }
      // insertAdjacentHTML, document.write, createContextualFragment
      if (ts.isPropertyAccessExpression(callee)) {
        const method = callee.name.text;
        if (method === "insertAdjacentHTML" || method === "createContextualFragment") hit(node, "editor-html-injection", `${method} ist im Editor-Code nicht erlaubt.`);
        if ((method === "write" || method === "writeln") && isGlobal(callee.expression, "document")) hit(node, "editor-html-injection", `document.${method} ist im Editor-Code nicht erlaubt.`);
        if (method === "setAttribute" || method === "setAttributeNS") {
          const attribute = stringValue(method === "setAttribute" ? node.arguments[0] : node.arguments[1]);
          if (attribute === null) hit(node, "editor-attribute", `${method} nur mit festem Attributnamen.`);
          else if (URL_ATTRIBUTES.test(attribute)) hit(node, "editor-attribute", `${method}("${attribute}") ist im Editor-Code nicht erlaubt.`);
        }
        const owner = callee.expression;
        if ((method === "assign" || method === "replace") && (isGlobal(owner, "location") || (ts.isPropertyAccessExpression(owner) && owner.name.text === "location" && ts.isIdentifier(owner.expression) && GLOBALS.has(owner.expression.text)))) {
          hit(node, "editor-navigation", `location.${method} ist im Editor-Code nicht erlaubt.`);
        }
        if (method === "open" && ts.isIdentifier(owner) && (owner.text === "window" || owner.text === "globalThis" || owner.text === "self")) hit(node, "editor-navigation", "window.open ist im Editor-Code nicht erlaubt.");
      } else if (ts.isIdentifier(callee) && callee.text === "open" && !declared.has("open")) {
        hit(node, "editor-navigation", "open() (window.open) ist im Editor-Code nicht erlaubt.");
      }
    }

    // Zuweisungen: innerHTML, outerHTML, srcdoc, on*, location
    if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) {
      const left = node.left;
      if (ts.isPropertyAccessExpression(left)) {
        const name = left.name.text;
        if (name === "innerHTML" || name === "outerHTML") hit(node, "editor-html-injection", `${name} zuweisen ist im Editor-Code nicht erlaubt (Text über textContent oder React).`);
        else if (URL_PROPERTIES.test(name)) hit(node, "editor-attribute", `Die Eigenschaft ${name} darf im Editor-Code nicht gesetzt werden.`);
        else if (name === "location" || (name === "href" && ts.isPropertyAccessExpression(left.expression) && left.expression.name.text === "location") || (name === "href" && isGlobal(left.expression, "location"))) {
          hit(node, "editor-navigation", "location zuweisen ist im Editor-Code nicht erlaubt.");
        }
      } else if (ts.isIdentifier(left) && left.text === "location" && !declared.has("location")) {
        hit(node, "editor-navigation", "location zuweisen ist im Editor-Code nicht erlaubt.");
      }
    }

    // React/WordPress: dangerouslySetInnerHTML, <RawHTML>
    if (ts.isJsxAttribute(node) && ts.isIdentifier(node.name) && node.name.text === "dangerouslySetInnerHTML") hit(node, "editor-html-injection", "dangerouslySetInnerHTML ist im Editor-Code nicht erlaubt.");
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && ts.isIdentifier(node.tagName) && node.tagName.text === "RawHTML") hit(node, "editor-html-injection", "<RawHTML> ist im Editor-Code nicht erlaubt.");
    if (ts.isIdentifier(node) && node.text === "RawHTML" && ts.isImportSpecifier(node.parent)) hit(node, "editor-html-injection", "RawHTML ist im Editor-Code nicht erlaubt.");

    // window[name]
    if (ts.isElementAccessExpression(node) && ts.isIdentifier(node.expression) && GLOBALS.has(node.expression.text) && !ts.isStringLiteral(node.argumentExpression) && !ts.isNumericLiteral(node.argumentExpression)) {
      hit(node, "editor-global-index", `${node.expression.text}[…] mit berechnetem Schlüssel ist im Editor-Code nicht erlaubt.`);
    }
    if (ts.isElementAccessExpression(node) && ts.isIdentifier(node.expression) && GLOBALS.has(node.expression.text)) {
      const key = stringValue(node.argumentExpression);
      if (key && (key === "eval" || key === "Function" || NETWORK.has(key))) hit(node, "editor-eval", `${node.expression.text}["${key}"] ist im Editor-Code nicht erlaubt.`);
    }

    // Absolute URLs in Strings, Templates und JSX-Text
    const literal = ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node) ? node.text : ts.isJsxText(node) ? node.text : null;
    if (literal !== null && foreignUrl(literal) && !(node.parent && (ts.isImportDeclaration(node.parent) || ts.isExportDeclaration(node.parent)))) {
      hit(node, "editor-foreign-url", `Absolute URL im Editor-Code ("${literal.trim().slice(0, 60)}"): Inhalte nur aus dem Paket, keine fremden Hosts.`);
    }

    ts.forEachChild(node, visit);
  };
  visit(source);
  const seen = new Set<string>();
  return hits.filter((h) => {
    const key = `${h.line}:${h.rule}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Absolute URLs in Styles (url(), @import). Kommentare zählen nicht. */
export function checkEditorStyle(content: string): RuleHit[] {
  // Nur Blockkommentare entfernen: "//" kann auch Teil von url(//host/…) sein.
  const stripped = content.replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, " "));
  const lineAt = (index: number) => stripped.slice(0, index).split("\n").length;
  const hits: RuleHit[] = [];
  for (const match of stripped.matchAll(/url\(\s*(["']?)([^"')]+)\1\s*\)/g)) {
    if (foreignUrl(match[2]!)) hits.push({ line: lineAt(match.index!), rule: "editor-foreign-url", message: `url(${match[2]!.trim()}) lädt von einem fremden Host; Bilder und Schriften gehören ins Paket.` });
  }
  for (const match of stripped.matchAll(/@import\s+(?:url\()?\s*["']([^"']+)["']/g)) {
    if (foreignUrl(match[1]!)) hits.push({ line: lineAt(match.index!), rule: "editor-foreign-url", message: `@import "${match[1]}" lädt von einem fremden Host.` });
  }
  return hits;
}
