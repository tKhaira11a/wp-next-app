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
 * Paket-Vertrag (docs/vibe-coder/COMPONENT-PACKAGE-SPEC.md): Prüfung eines hochgeladenen
 * Komponenten-Pakets. Dieselbe Funktion nutzen der Builder (POST /package/validate, vor jeder
 * Integration) und der lokale Validator (npm run vibe:validate), damit beide exakt dasselbe prüfen.
 *
 * Ein Paket enthält einen oder mehrere Ordner <slug>/ mit component.manifest.json und src/
 * (genau wie components/<slug>/ im Komponenten-Repo). Varianten:
 *   A  Manifest ohne block: Next-Komponente, der Editor wird aus dem Manifest generiert
 *   B  Manifest mit editorFor: nur eigener Editor für eine schon hochgeladene Komponente
 *   C  Manifest mit block: Next-Komponente plus eigener Editor
 * Ergebnis: Fehlerliste (Datei, Zeile, Regel, Schwere, Meldung, Hinweis); nur ohne Fehler wird
 * integriert, nie teilweise.
 */

import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { packageName, type Allowlist } from "./analyze.ts";
import { manifestCheck, runChecks } from "./check.ts";
import { checkComposer, syncFacts } from "./composer.ts";
import { within } from "./editor.ts";
import { VERSION_RE, withPackages, type ApprovedPackage } from "./packages.ts";
import type { NormalizedFile } from "./sources.ts";
import { text } from "./sources.ts";

export type Severity = "error" | "warning";

export interface Problem {
  /** Pfad im Paket (z. B. "feature-liste/src/FeatureListe.tsx"), "" für das Paket. */
  file: string;
  /** 1-basiert, 0 = ganze Datei */
  line: number;
  rule: string;
  severity: Severity;
  message: string;
  hint?: string;
}

export type Variant = "A" | "B" | "C";

/** Bekannte Komponente der Instanz (mitgeliefert oder hochgeladen). */
export interface RegistryComponent {
  slug: string;
  origin: "builtin" | "uploaded";
  token: string;
  blockName: string;
  cptSlug: string;
  /** Vollständiges Manifest (für hochgeladene: Variante B führt es mit dem neuen Editor zusammen). */
  manifest?: Record<string, any>;
  /** Quelldateien unter src/ (Server); fehlen sie (Snapshot), nimmt der Probelauf Platzhalter. */
  files?: NormalizedFile[];
}

export interface GeneratorApi {
  loadManifests: (root: string, componentsDir?: string) => unknown[];
  generate: (loaded: unknown[]) => Map<string, string | Buffer>;
  specVersionProblem: (manifest: unknown) => string | null;
  manifestValidator: (root: string) => ((data: unknown) => boolean) & { errors?: Array<{ instancePath: string; message?: string; params?: Record<string, unknown> }> | null };
}

export interface PackageContext {
  /** Wurzel mit schemas/, tools/nextpress-gen, components/ (mitgelieferte) und Bestandsdateien. */
  repoRoot: string;
  generator: GeneratorApi;
  /** Basis-Allowlist (ohne Admin-Freigaben). */
  base: Allowlist;
  /** Vom Admin freigegebene npm-Pakete mit exakter Version. */
  approved: ApprovedPackage[];
  /** tsc: wp-next-app mit tsconfig/src und Ordner mit node_modules. */
  nextApp?: string;
  nextModules?: string;
  /** Hochgeladene (und mitgelieferte) Komponenten der Instanz. */
  registry: RegistryComponent[];
}

export interface PackageComponentResult {
  folder: string;
  slug: string;
  variant: Variant;
  /** Zusammengeführtes Manifest, so wie es ins Komponenten-Repo geht. */
  manifest: Record<string, any> | null;
  /** Präfix der src/-Dateien im Paket (z. B. "feature-liste/src/"). */
  srcPrefix: string;
  files: string[];
  /** Variante B: Next-Dateien der bestehenden Komponente bleiben, nur der Editor wird ersetzt. */
  editorOnly: boolean;
  /** true: Slug existiert schon als hochgeladene Komponente (Update). */
  update: boolean;
}

export interface PackageResult {
  ok: boolean;
  specVersion: number | null;
  variant: Variant | "gemischt" | null;
  components: PackageComponentResult[];
  problems: Problem[];
}

export const MANIFEST_FILE = "component.manifest.json";

/** Regeln der Paketprüfung (ohne Code-Regeln aus analyze/editor-rules/lint); Tabelle in der Spezifikation. */
export const PACKAGE_RULES: ReadonlyArray<{ id: string; meaning: string }> = [
  { id: "package-files", meaning: "Archiv: Pfad, Dateityp, Anzahl oder Größe nicht erlaubt" },
  { id: "package-manifest-missing", meaning: "kein component.manifest.json (der Code wird trotzdem geprüft)" },
  { id: "package-stray-file", meaning: "Datei außerhalb von <slug>/component.manifest.json und <slug>/src/**" },
  { id: "package-file-missing", meaning: "Pflichtdatei fehlt (render-Datei; bei eigenem Editor block.json, index.js, save.js)" },
  { id: "package-path-conflict", meaning: "Variante B: Editor-Ordner überschneidet sich mit Next-Dateien der Komponente" },
  { id: "manifest-json", meaning: "Manifest ist kein gültiges JSON" },
  { id: "spec-version", meaning: "specVersion fehlt oder wird nicht unterstützt (Warnung: veraltetes manifestVersion)" },
  { id: "schema", meaning: "Manifest verletzt schemas/component-manifest.schema.json" },
  { id: "manifest-slug", meaning: "slug ungleich Ordnername oder doppelt im Paket" },
  { id: "slug-builtin", meaning: "slug gehört einer mitgelieferten Komponente" },
  { id: "editor-target-unknown", meaning: "Variante B: keine hochgeladene Komponente mit token.name = editorFor" },
  { id: "editor-target-builtin", meaning: "Variante B: editorFor nennt eine mitgelieferte Komponente" },
  { id: "composer-save", meaning: "save() gibt nicht genau das Token (+ <InnerBlocks.Content />) aus" },
  { id: "composer-block-name", meaning: "block.json name ≠ manifest.blockName" },
  { id: "composer-parent", meaning: "block.json parent passt nicht zu manifest.parent" },
  { id: "composer-cptid", meaning: "block.json ohne Attribut cptId (number)" },
  { id: "composer-attribute", meaning: "block.json ohne Attribut für ein Manifest-Feld bzw. falscher Typ" },
  { id: "composer-style", meaning: "Warnung: block.json ohne Attribut style (Zusatz-CSS der AI ginge verloren)" },
  { id: "composer-meta", meaning: "Code schreibt Meta-Keys, die das Manifest nicht registriert" },
  { id: "composer-cpt", meaning: "Code speichert in einen anderen CPT als cpt.slug" },
  { id: "composer-token", meaning: "save.js nennt ein anderes Token als token.name" },
  { id: "composer-sync", meaning: "Warnung: CPT-Einträge ohne useCptSync aus @nextpress/editor" },
  { id: "editor-own-helper", meaning: "eigene Kopie eines gemeinsamen Helfers (useCptSync)" },
  { id: "editor-runtime-export", meaning: "Import eines Namens, den @nextpress/editor nicht exportiert" },
  { id: "dependency-undeclared", meaning: "importiertes npm-Paket fehlt in dependencies" },
  { id: "dependency-version", meaning: "Version in dependencies nicht exakt (z. B. ^1.2.3)" },
  { id: "dependency-unapproved", meaning: "Paket ist auf der Instanz nicht freigegeben" },
  { id: "dependency-version-mismatch", meaning: "freigegeben ist eine andere Version" },
  { id: "dependency-unused", meaning: "Warnung: Paket in dependencies wird nicht importiert" },
  { id: "generator", meaning: "Probelauf des Generators: Querbezüge (CPT, Token, Block-Name, Kinder) ungültig" },
  { id: "license-header", meaning: "Warnung: Quelldatei ohne GPL-Header (SPEC §11)" },
  { id: "tsc", meaning: "TypeScript-Fehler (tsconfig von wp-next-app, strict)" },
  { id: "hinweis", meaning: "Warnung aus Analyse, ESLint oder tsc (z. B. Typen eines Pakets nicht geprüft)" },
];

/** Kurze Hinweise je Regel (Abschnitt der Spezifikation). */
const HINTS: Array<[RegExp, string]> = [
  [/^package-/, "SPEC §2 Archivstruktur: je Komponente <slug>/component.manifest.json + <slug>/src/."],
  [/^(spec-version|schema|manifest-)/, "SPEC §3 Manifest; Schema: schemas/component-manifest.schema.json."],
  [/^(slug-builtin|editor-target)/, "SPEC §2.3 Variante B / §3.1 Slugs."],
  [/^composer-/, "SPEC §4 Konventionen für eigenen Editor-Code (Token, block.json, Meta, Sync)."],
  [/^editor-own-helper|^editor-runtime/, "SPEC §5 Gemeinsame Laufzeit-Helfer (@nextpress/editor)."],
  [/^(import|editor-import|editor-outside-root|editor-absolute|editor-package|editor-node|scss-next)/, "SPEC §6 Importe und Assets."],
  [/^dependency-/, "SPEC §7 Abhängigkeiten (exakte Version, Freigabe durch Admins)."],
  [/^editor-/, "SPEC §9.1 Sicherheitsregeln für Editor-Code."],
  [/^(forbidden-|dynamic-import|global-index|use-server|dangerous-html|cookie|require|no-|react-hooks)/, "SPEC §9 Sicherheitsregeln."],
  [/^license-header/, "SPEC §11 Lizenz-Header."],
  [/^tsc/, "SPEC §10 TypeScript (strict, tsconfig von wp-next-app)."],
  [/^generator/, "SPEC §3 Manifest (Querbezüge: CPT, Token, Block-Name eindeutig)."],
  [/^(prop-|entry)/, "SPEC §10 TypeScript: Props optional mit Standardwert; render.component bzw. render.mapper (§3.4)."],
  [/^hinweis/, "Hinweis, kein Fehler; Details in der Meldung."],
];
export const hintFor = (rule: string): string | undefined => HINTS.find(([re]) => re.test(rule))?.[1];

const SLUG = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

/** Zeile zu einem JSON-Pointer (grob: Schlüssel der Reihe nach suchen). */
export function lineOfPointer(source: string, pointer: string): number {
  let position = 0;
  for (const segment of pointer.split("/").filter(Boolean)) {
    if (/^\d+$/.test(segment)) continue;
    const index = source.indexOf(JSON.stringify(segment.replace(/~1/g, "/").replace(/~0/g, "~")), position);
    if (index >= 0) position = index;
  }
  return source.slice(0, position).split("\n").length;
}

interface Layout {
  folder: string;
  prefix: string;
  manifestFile: NormalizedFile;
  src: NormalizedFile[];
}

function layoutOf(files: readonly NormalizedFile[], problems: Problem[]): Layout[] {
  const add = (file: string, rule: string, message: string) => problems.push({ file, line: 0, rule, severity: "error", message });
  if (files.some((f) => f.path === MANIFEST_FILE)) {
    const manifestFile = files.find((f) => f.path === MANIFEST_FILE)!;
    for (const f of files) if (f !== manifestFile && !f.path.startsWith("src/")) add(f.path, "package-stray-file", `${f.path} liegt außerhalb von src/; erlaubt sind nur ${MANIFEST_FILE} und src/**.`);
    return [{ folder: "", prefix: "", manifestFile, src: files.filter((f) => f.path.startsWith("src/")).map((f) => ({ ...f, path: f.path.slice(4) })) }];
  }
  const folders = [...new Set(files.filter((f) => f.path.split("/").length === 2 && f.path.endsWith("/" + MANIFEST_FILE)).map((f) => f.path.split("/")[0]!))].sort();
  if (!folders.length) {
    add("", "package-manifest-missing", `Kein ${MANIFEST_FILE} gefunden. Ein Paket enthält je Komponente einen Ordner <slug>/ mit ${MANIFEST_FILE} und src/.`);
    return [];
  }
  for (const f of files) {
    const [top, second] = f.path.split("/");
    if (!folders.includes(top!)) add(f.path, "package-stray-file", `${f.path} gehört zu keinem Komponenten-Ordner (${folders.join(", ")}).`);
    else if (f.path !== `${top}/${MANIFEST_FILE}` && second !== "src") add(f.path, "package-stray-file", `${f.path}: In ${top}/ sind nur ${MANIFEST_FILE} und src/** erlaubt.`);
  }
  return folders.map((folder) => ({
    folder,
    prefix: `${folder}/`,
    manifestFile: files.find((f) => f.path === `${folder}/${MANIFEST_FILE}`)!,
    src: files.filter((f) => f.path.startsWith(`${folder}/src/`)).map((f) => ({ ...f, path: f.path.slice(folder.length + 5) })),
  }));
}

/** Platzhalter für Next-Dateien, die nur auf der Instanz liegen (Snapshot ohne Quellen). */
function placeholderFiles(manifest: Record<string, any>): NormalizedFile[] {
  const out: NormalizedFile[] = [];
  const file = manifest.render?.mapper ?? manifest.render?.component?.file;
  if (typeof file === "string") {
    const exp = manifest.render?.component?.export ?? "default";
    const code = manifest.render?.mapper || exp === "default" ? "export default function Placeholder() { return null; }\n" : `export function ${exp}() { return null; }\n`;
    out.push({ path: file, data: Buffer.from(code) });
  }
  return out;
}

function writeComponent(dir: string, manifest: Record<string, any>, files: readonly NormalizedFile[]) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, MANIFEST_FILE), JSON.stringify(manifest, null, 2));
  for (const file of files) {
    mkdirSync(dirname(join(dir, "src", file.path)), { recursive: true });
    writeFileSync(join(dir, "src", file.path), file.data);
  }
}

/** Variante B: Next-Dateien der bestehenden Komponente + neuer Editor (alter Editor-Ordner entfällt). */
export function mergeEditor(existing: readonly NormalizedFile[], previousRoot: string | null, root: string, editor: readonly NormalizedFile[]): NormalizedFile[] {
  const kept = existing.filter((f) => !(previousRoot && within(f.path, previousRoot)) && !within(f.path, root));
  return [...kept, ...editor];
}

/** Doppelte Meldungen und Folgefehler entfernen, lange Listen kürzen (in place). */
function tidy(problems: Problem[]): void {
  const importAt = new Set(problems.filter((p) => /^(import|import-missing)$/.test(p.rule)).map((p) => `${p.file}|${p.line}`));
  // Querbezüge in block.json meldet die Composer-Prüfung genauer (mit Datei); der Generator wiederholt sie.
  const composerErrors = problems.some((p) => /^composer-/.test(p.rule) && p.severity === "error");
  const seen = new Set<string>();
  const kept = problems.filter((p) => {
    if (composerErrors && p.rule === "generator" && /block\.json/.test(p.message)) return false;
    if (p.rule === "tsc" && p.message.startsWith("TS2307") && importAt.has(`${p.file}|${p.line}`)) return false;
    const key = `${p.file}|${p.line}|${p.rule}|${p.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  for (const p of kept) {
    p.message = p.message.replace(/ Bisher erlaubt: .*$/s, "");
    p.hint ??= hintFor(p.rule);
  }
  problems.splice(0, problems.length, ...kept);
}

export async function validatePackage(files: readonly NormalizedFile[], ctx: PackageContext): Promise<PackageResult> {
  const problems: Problem[] = [];
  const components: PackageComponentResult[] = [];
  const merged = new Map<string, { manifest: Record<string, any>; files: NormalizedFile[] }>();
  const push = (p: Omit<Problem, "hint"> & { hint?: string }) => problems.push({ ...p, hint: p.hint ?? hintFor(p.rule) });
  const layouts = layoutOf(files, problems);
  const validate = ctx.generator.manifestValidator(ctx.repoRoot);
  const uploaded = ctx.registry.filter((c) => c.origin === "uploaded");
  const builtin = ctx.registry.filter((c) => c.origin === "builtin");
  let specVersion: number | null = null;

  // Ohne Manifest: kein Paket. Den Code trotzdem prüfen, damit die Fehlerliste vollständig ist.
  if (!layouts.length && files.length) {
    const result = await runChecks(files, { allow: ctx.base, nextApp: ctx.nextApp, nextModules: ctx.nextModules });
    for (const v of result.violations) {
      if (v.rule === "entry") continue; // ohne Manifest gibt es keine render-Datei
      push({ file: v.file, line: v.line, rule: v.rule, severity: v.rule === "prop-unsupported" ? "warning" : "error", message: v.message });
    }
    for (const block of result.editorBlocks) {
      const editorFiles = files.filter((f) => (block.root ? within(f.path, block.root) : block.files.includes(f.path)) && /\.[jt]sx?$/.test(f.path));
      for (const p of syncFacts(editorFiles).problems) push(p);
    }
  }

  for (const layout of layouts) {
    const manifestPath = layout.manifestFile.path;
    const source = text(layout.manifestFile);
    let manifest: Record<string, any>;
    try {
      manifest = JSON.parse(source);
    } catch (error) {
      const position = Number(/position (\d+)/.exec((error as Error).message)?.[1] ?? 0);
      push({ file: manifestPath, line: source.slice(0, position).split("\n").length, rule: "manifest-json", severity: "error", message: `Kein gültiges JSON: ${(error as Error).message}` });
      continue;
    }
    const versionProblem = ctx.generator.specVersionProblem(manifest);
    if (versionProblem) {
      push({ file: manifestPath, line: lineOfPointer(source, "/specVersion"), rule: "spec-version", severity: "error", message: versionProblem });
      continue;
    }
    if (manifest.manifestVersion !== undefined) {
      push({ file: manifestPath, line: lineOfPointer(source, "/manifestVersion"), rule: "spec-version", severity: "warning", message: "manifestVersion ist veraltet; specVersion verwenden." });
    }
    specVersion = Number(manifest.specVersion ?? manifest.manifestVersion);
    if (!validate(manifest)) {
      const seen = new Set<string>();
      for (const err of validate.errors ?? []) {
        // if/then/else-Meldungen ohne Aussage weglassen
        if (err.message?.startsWith('must match "') ) continue;
        const detail = err.params && "additionalProperty" in err.params ? ` ("${String(err.params.additionalProperty)}")` : err.params && "allowedValues" in err.params ? ` (${JSON.stringify(err.params.allowedValues)})` : "";
        const message = `${err.instancePath || "/"} ${err.message ?? "ungültig"}${detail}`;
        if (seen.has(message)) continue;
        seen.add(message);
        push({ file: manifestPath, line: lineOfPointer(source, err.instancePath), rule: "schema", severity: "error", message });
      }
      continue;
    }

    const variant: Variant = manifest.editorFor ? "B" : manifest.block ? "C" : "A";
    let target: RegistryComponent | undefined;
    let full: Record<string, any> = manifest;
    let srcFiles = layout.src;
    let editorOnly = false;

    if (variant === "B") {
      target = uploaded.find((c) => c.token === manifest.editorFor);
      if (!target) {
        const isBuiltin = builtin.some((c) => c.token === manifest.editorFor);
        push({
          file: manifestPath, line: lineOfPointer(source, "/editorFor"), rule: isBuiltin ? "editor-target-builtin" : "editor-target-unknown", severity: "error",
          message: isBuiltin
            ? `"${manifest.editorFor}" ist eine mitgelieferte Komponente; Variante B gilt nur für hochgeladene Komponenten.`
            : `Keine hochgeladene Komponente mit token.name "${manifest.editorFor}" (vorhanden: ${uploaded.map((c) => c.token).join(", ") || "keine"}).`,
        });
        continue;
      }
      if (!target.manifest) {
        push({ file: manifestPath, line: 0, rule: "editor-target-unknown", severity: "error", message: `Das Manifest von "${target.slug}" ist nicht bekannt (Snapshot zu alt?).` });
        continue;
      }
      const previous = target.manifest;
      full = { ...previous, specVersion: 1, block: manifest.block };
      delete full.manifestVersion;
      const outside = layout.src.filter((f) => !within(f.path, manifest.block.root));
      for (const f of outside) push({ file: `${layout.prefix}src/${f.path}`, line: 0, rule: "package-stray-file", severity: "error", message: `Variante B enthält nur Editor-Code unter src/${manifest.block.root}/.` });
      const existing = target.files ?? placeholderFiles(previous);
      for (const f of existing) {
        if (within(f.path, manifest.block.root) && !(previous.block && within(f.path, previous.block.root))) {
          push({ file: `${layout.prefix}src/${f.path}`, line: 0, rule: "package-path-conflict", severity: "error", message: `src/${f.path} gehört schon zur Next-Komponente "${target.slug}"; anderen Editor-Ordner wählen.` });
        }
      }
      srcFiles = mergeEditor(existing, previous.block?.root ?? null, manifest.block.root, layout.src.filter((f) => within(f.path, manifest.block.root)));
      editorOnly = true;
    } else {
      if (layout.folder && manifest.slug !== layout.folder) {
        push({ file: manifestPath, line: lineOfPointer(source, "/slug"), rule: "manifest-slug", severity: "error", message: `slug "${manifest.slug}" muss dem Ordnernamen "${layout.folder}" entsprechen.` });
      }
      if (builtin.some((c) => c.slug === manifest.slug)) {
        push({ file: manifestPath, line: lineOfPointer(source, "/slug"), rule: "slug-builtin", severity: "error", message: `"${manifest.slug}" ist eine mitgelieferte Komponente und kann nicht ersetzt werden.` });
      }
      const renderFile = manifest.render?.mapper ?? manifest.render?.component?.file;
      if (manifest.render?.factory && renderFile && !layout.src.some((f) => f.path === renderFile)) {
        push({ file: manifestPath, line: lineOfPointer(source, manifest.render?.mapper ? "/render/mapper" : "/render/component/file"), rule: "package-file-missing", severity: "error", message: `${layout.prefix}src/${renderFile} fehlt (render).` });
      }
    }
    const slug = String(full.slug);
    if (merged.has(slug)) {
      push({ file: manifestPath, line: 0, rule: "manifest-slug", severity: "error", message: `Slug "${slug}" kommt im Paket doppelt vor.` });
      continue;
    }
    if (full.block) {
      for (const name of ["block.json", "index.js", "save.js"]) {
        const path = `${full.block.dir}/${name}`;
        if (!srcFiles.some((f) => f.path === path)) push({ file: `${layout.prefix}src/${path}`, line: 0, rule: "package-file-missing", severity: "error", message: `src/${path} fehlt (eigener Editor, block.dir "${full.block.dir}").` });
      }
    }

    // Abhängigkeiten: Analyse mit den deklarierten Paketen, Abgleich mit Freigaben separat
    const declared = (manifest.dependencies ?? full.dependencies ?? {}) as Record<string, string>;
    const allow = withPackages(ctx.base, Object.keys(declared).map((name) => ({ name, version: declared[name]! })));
    const checks = manifestCheck(full);
    const renderFile = checks.renderFile;
    const result = await runChecks(srcFiles, {
      allow,
      nextApp: ctx.nextApp,
      nextModules: ctx.nextModules,
      entryHint: checks.entryHint,
      editorRoots: checks.editorRoots,
    });
    const fromPackage = new Set(layout.src.map((f) => f.path));
    const where = (file: string) => (fromPackage.has(file) ? `${layout.prefix}src/${file}` : file ? `(${target?.slug ?? slug}) src/${file}` : manifestPath);
    for (const v of result.violations) {
      if (variant === "B" && !fromPackage.has(v.file)) continue; // Next-Code der bestehenden Komponente: schon integriert
      const severity = checks.severity(v.rule);
      if (severity) push({ file: where(v.file), line: v.line, rule: v.rule, severity, message: v.message });
    }
    for (const note of result.notes) {
      const m = /^(.+?):(\d+): (.*)$/s.exec(note);
      if (m && variant === "B" && !fromPackage.has(m[1]!)) continue;
      if (/^Mehrere mögliche Einstiegskomponenten|wird beim Build ergänzt|nicht als Feld angeboten/.test(note)) continue;
      push(m ? { file: where(m[1]!), line: Number(m[2]), rule: "hinweis", severity: "warning", message: m[3]! } : { file: manifestPath, line: 0, rule: "hinweis", severity: "warning", message: note });
    }

    for (const f of layout.src) {
      if (/\.(tsx?|jsx?|s?css)$/i.test(f.path) && !/GNU General Public License/.test(text(f).slice(0, 2000))) {
        push({ file: `${layout.prefix}src/${f.path}`, line: 1, rule: "license-header", severity: "warning", message: "GPL-Header fehlt am Dateianfang." });
      }
    }

    if (full.block) {
      const block = result.editorBlocks.find((b) => b.dir === full.block.dir);
      if (block) for (const p of checkComposer(full, block, srcFiles)) push({ ...p, file: where(p.file) });
      else push({ file: `${layout.prefix}src/${full.block.dir}/block.json`, line: 0, rule: "package-file-missing", severity: "error", message: `Kein Block in src/${full.block.dir}/ erkannt (block.json + index.js).` });
    }

    if (variant !== "B") {
      const basePackages = new Set(ctx.base.packages.map(packageName));
      const imported = new Set(result.imports.packages.map(packageName));
      for (const name of imported) {
        if (basePackages.has(name) || ctx.base.packages.includes(name)) continue;
        const version = declared[name];
        const approved = ctx.approved.find((p) => p.name === name);
        if (!version) {
          push({ file: manifestPath, line: lineOfPointer(source, "/dependencies"), rule: "dependency-undeclared", severity: "error", message: `Paket "${name}" wird importiert, steht aber nicht in "dependencies" (exakte Version, z. B. "${name}": "${approved?.version ?? "1.2.3"}").` });
        } else if (!VERSION_RE.test(version)) {
          push({ file: manifestPath, line: lineOfPointer(source, `/dependencies/${name}`), rule: "dependency-version", severity: "error", message: `"${name}": "${version}" ist keine exakte Version (z. B. "1.2.3", ohne ^ oder ~).` });
        } else if (!approved) {
          push({ file: manifestPath, line: lineOfPointer(source, `/dependencies/${name}`), rule: "dependency-unapproved", severity: "error", message: `Paket "${name}@${version}" ist auf der Instanz nicht freigegeben. Ein Administrator gibt es unter Vibe-Coder → Komponenten frei.` });
        } else if (approved.version !== version) {
          push({ file: manifestPath, line: lineOfPointer(source, `/dependencies/${name}`), rule: "dependency-version-mismatch", severity: "error", message: `"${name}": "${version}", freigegeben ist ${approved.version}.` });
        }
      }
      for (const name of Object.keys(declared)) {
        if (!imported.has(name)) push({ file: manifestPath, line: lineOfPointer(source, `/dependencies/${name}`), rule: "dependency-unused", severity: "warning", message: `"${name}" steht in dependencies, wird aber nicht importiert.` });
      }
    }

    merged.set(slug, { manifest: { ...full, slug }, files: srcFiles });
    components.push({
      folder: layout.folder,
      slug,
      variant,
      manifest: { ...full, slug },
      srcPrefix: `${layout.prefix}src/`,
      files: layout.src.map((f) => f.path),
      editorOnly,
      update: uploaded.some((c) => c.slug === slug),
    });
  }

  // Generator-Probelauf mit dem ganzen System (Querbezüge: CPT, Token, Block-Namen, Kinder)
  if (merged.size && !problems.some((p) => p.severity === "error" && /^(schema|spec-version|manifest-json)$/.test(p.rule))) {
    const tmp = mkdtempSync(join(tmpdir(), "npvc-package-"));
    try {
      const dir = join(tmp, "components");
      mkdirSync(dir, { recursive: true });
      const builtinDir = join(ctx.repoRoot, "components");
      if (existsSync(builtinDir)) for (const entry of readdirSync(builtinDir)) cpSync(join(builtinDir, entry), join(dir, entry), { recursive: true });
      for (const c of uploaded) {
        if (merged.has(c.slug) || !c.manifest) continue;
        writeComponent(join(dir, c.slug), c.manifest, c.files ?? placeholderFiles(c.manifest));
      }
      for (const [slug, m] of merged) writeComponent(join(dir, slug), m.manifest, m.files);
      try {
        ctx.generator.generate(ctx.generator.loadManifests(ctx.repoRoot, dir));
      } catch (error) {
        const lines = ((error as { problems?: string[] }).problems ?? (error as Error).message.split("\n")).filter(Boolean);
        for (const line of lines) {
          const slug = /^([a-z0-9-]+)[:/ ]/.exec(line)?.[1];
          const component = components.find((c) => c.slug === slug);
          if (slug && !component && !merged.has(slug)) continue; // Problem einer anderen Komponente der Instanz
          push({ file: component ? `${component.folder ? component.folder + "/" : ""}${MANIFEST_FILE}` : "", line: 0, rule: "generator", severity: "error", message: line.trim() });
        }
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }

  tidy(problems);
  const variants = [...new Set(components.map((c) => c.variant))];
  const ok = !problems.some((p) => p.severity === "error") && components.length > 0;
  problems.sort((a, b) => Number(a.severity === "warning") - Number(b.severity === "warning") || a.file.localeCompare(b.file) || a.line - b.line);
  return { ok, specVersion, variant: variants.length === 1 ? variants[0]! : variants.length ? "gemischt" : null, components, problems };
}
