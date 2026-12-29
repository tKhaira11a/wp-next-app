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
 * Quelldateien einer Komponente (Upload oder von der AI geschrieben): Normalisierung und
 * Prüfung der Pfade, Endungen und Größen, bevor irgendetwas auf die Platte geschrieben wird
 * (E-8: Zip-Slip, Allowlist der Endungen, kein package.json).
 */

export interface SourceFile {
  /** Relativer Pfad mit "/" (z. B. "PricingTable.tsx", "parts/Row.tsx"). */
  path: string;
  /** Inhalt base64-kodiert (Transport) */
  content: string;
}

export interface NormalizedFile {
  path: string;
  data: Buffer;
}

export const LIMITS = {
  files: 60,
  fileBytes: 1024 * 1024,
  totalBytes: 5 * 1024 * 1024,
  pathLength: 160,
  depth: 5,
};

export const CODE_EXT = /\.(tsx|ts|jsx|js)$/i;
export const ALLOWED_EXT = /\.(tsx|ts|jsx|js|css|scss|svg|png|jpe?g|webp|gif|woff2|json)$/i;
/** Werden stillschweigend verworfen (typische Beilagen von Exporten). */
const IGNORED = /(^|\/)(package(-lock)?\.json|yarn\.lock|pnpm-lock\.yaml|tsconfig\.json|readme\.md|license(\.\w+)?|\.ds_store|thumbs\.db)$/i;
const SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;

export class SourceError extends Error {}

/**
 * Prüft und normalisiert die Dateien. Wirft SourceError mit einer verständlichen Meldung.
 * Ein gemeinsamer Wurzelordner (Zip eines Ordners) wird entfernt.
 */
export function normalizeSources(files: readonly SourceFile[]): { files: NormalizedFile[]; ignored: string[] } {
  if (!Array.isArray(files) || files.length === 0) throw new SourceError("Keine Dateien übergeben.");
  if (files.length > LIMITS.files) throw new SourceError(`Zu viele Dateien (${files.length}, erlaubt ${LIMITS.files}).`);

  const ignored: string[] = [];
  const out: NormalizedFile[] = [];
  let total = 0;
  for (const file of files) {
    if (!file || typeof file.path !== "string" || typeof file.content !== "string") {
      throw new SourceError("Ungültiger Dateieintrag.");
    }
    // macOS-Beilagen (__MACOSX/, ._Datei) vor der strengen Namensprüfung verwerfen
    const rawParts = file.path.split("/");
    if (!rawParts.includes("..") && (rawParts[0] === "__MACOSX" || rawParts[rawParts.length - 1]!.startsWith("._"))) {
      ignored.push(file.path);
      continue;
    }
    const path = checkPath(file.path);
    if (IGNORED.test(path)) {
      ignored.push(path);
      continue;
    }
    if (!ALLOWED_EXT.test(path)) {
      throw new SourceError(`Dateityp nicht erlaubt: ${path} (erlaubt: .tsx .ts .jsx .js .css .scss .svg .png .jpg .webp .gif .woff2 .json).`);
    }
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(file.content)) throw new SourceError(`Inhalt von ${path} ist nicht base64-kodiert.`);
    const data = Buffer.from(file.content, "base64");
    if (data.length > LIMITS.fileBytes) throw new SourceError(`${path} ist zu groß (max. ${LIMITS.fileBytes / 1024} KB).`);
    total += data.length;
    if (total > LIMITS.totalBytes) throw new SourceError(`Dateien zusammen zu groß (max. ${LIMITS.totalBytes / 1024 / 1024} MB).`);
    if (out.some((existing) => existing.path.toLowerCase() === path.toLowerCase())) {
      throw new SourceError(`Datei doppelt: ${path}`);
    }
    out.push({ path, data });
  }
  if (out.length === 0) throw new SourceError("Keine verwertbaren Dateien (nur ignorierte Beilagen).");
  return { files: stripCommonRoot(out), ignored };
}

function checkPath(raw: string): string {
  if (raw.length > LIMITS.pathLength) throw new SourceError(`Pfad zu lang: ${raw.slice(0, 40)}…`);
  if (raw.includes("\\") || raw.includes("\0")) throw new SourceError(`Ungültiger Pfad: ${raw}`);
  if (raw.startsWith("/") || /^[A-Za-z]:/.test(raw)) throw new SourceError(`Absoluter Pfad nicht erlaubt: ${raw}`);
  const parts = raw.split("/").filter((part) => part !== "" && part !== ".");
  if (parts.length === 0) throw new SourceError(`Ungültiger Pfad: ${raw}`);
  if (parts.length > LIMITS.depth + 1) throw new SourceError(`Zu tief verschachtelt: ${raw}`);
  for (const part of parts) {
    if (part === "..") throw new SourceError(`Pfad verlässt das Archiv: ${raw}`);
    if (!SEGMENT.test(part)) throw new SourceError(`Ungültiger Datei- oder Ordnername: ${raw}`);
  }
  return parts.join("/");
}

function stripCommonRoot(files: NormalizedFile[]): NormalizedFile[] {
  const first = files[0]!.path.split("/");
  if (first.length < 2) return files;
  const root = first[0]!;
  if (!files.every((file) => file.path.startsWith(root + "/"))) return files;
  return files.map((file) => ({ ...file, path: file.path.slice(root.length + 1) }));
}

/** Text einer Datei (nur für Code/CSS/JSON/SVG sinnvoll). */
export function text(file: NormalizedFile): string {
  return file.data.toString("utf8");
}
