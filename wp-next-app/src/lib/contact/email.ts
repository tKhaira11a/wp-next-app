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
 * Aufbau der Kontaktformular-Mail. Rein funktional, damit testbar.
 *
 * Empfänger, Absender, Betreff und Vorlage kommen ausschließlich aus dem Formular-CPT in
 * WordPress (serverseitig geladen), nie aus dem Request: sonst wäre /api/send-email ein
 * offenes Mail-Relay.
 */
import { prepareHtmlContent } from "@/utils/ParsingHelper";

export interface ContactFormConfig {
  from: string;
  to: string;
  subject: string;
  message: string;
}

export interface EmailAttachment {
  content: string;
  contentType: string;
  filename: string;
}

export interface ContactEmail {
  to: string[];
  replyTo?: string;
  subject: string;
  html: string;
}

/** Feldwerte kommen als { "<typ>_<feldId>": wert }. */
export type SubmittedValues = Record<string, unknown>;

export const LIMITS = {
  fields: 100,
  valueLength: 10_000,
  attachments: 5,
  /** Summe der Base64-Inhalte (≈ 7,5 MB Dateien). */
  attachmentBytes: 10 * 1024 * 1024,
} as const;

const EMAIL = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const plainText = (html: string) => prepareHtmlContent(html).replace(/<[^>]*>/g, "").trim();

export function parseAddressList(value: string): string[] {
  // Zeilenumbrüche/Tags vorher zu Trennern machen (prepareHtmlContent entfernt Umbrüche).
  return plainText((value ?? "").replace(/<[^>]*>|[\r\n]+/g, " "))
    .split(/[,;\s]+/)
    .map((v) => v.trim())
    .filter((v) => EMAIL.test(v));
}

export class InvalidSubmission extends Error {}

/** Normalisiert Feldwerte: nur Strings/Zahlen/Booleans, begrenzt, nach Feld-ID indiziert. */
export function normalizeValues(values: unknown): Map<string, string> {
  if (!values || typeof values !== "object" || Array.isArray(values)) {
    throw new InvalidSubmission("formValues fehlt");
  }
  const entries = Object.entries(values as SubmittedValues);
  if (entries.length > LIMITS.fields) throw new InvalidSubmission("zu viele Felder");
  const result = new Map<string, string>();
  for (const [key, raw] of entries) {
    const id = key.split("_")[1];
    if (!id) continue;
    if (!["string", "number", "boolean"].includes(typeof raw)) continue;
    const value = String(raw);
    if (value.length > LIMITS.valueLength) throw new InvalidSubmission(`Feld ${id} zu lang`);
    result.set(id, value);
  }
  return result;
}

export function validateAttachments(attachments: unknown): EmailAttachment[] {
  if (attachments === undefined || attachments === null) return [];
  if (!Array.isArray(attachments)) throw new InvalidSubmission("attachment muss eine Liste sein");
  if (attachments.length > LIMITS.attachments) throw new InvalidSubmission("zu viele Anhänge");
  let total = 0;
  return attachments.map((a) => {
    if (!a || typeof a.content !== "string" || typeof a.filename !== "string") {
      throw new InvalidSubmission("ungültiger Anhang");
    }
    total += a.content.length;
    if (total > LIMITS.attachmentBytes) throw new InvalidSubmission("Anhänge zu groß");
    return {
      content: a.content,
      filename: a.filename.replace(/[\\/\r\n]/g, "_").slice(0, 200),
      contentType: typeof a.contentType === "string" ? a.contentType.slice(0, 100) : "application/octet-stream",
    };
  });
}

/** Ersetzt {feldId} in der Vorlage durch die (HTML-escapten) Werte. */
export function buildContactEmail(form: ContactFormConfig, values: Map<string, string>): ContactEmail {
  const to = parseAddressList(form.to);
  if (to.length === 0) throw new Error("Formular hat keinen gültigen Empfänger");
  const replyTo = parseAddressList(form.from)[0];
  const html = prepareHtmlContent(form.message).replace(/\{([\w-]+)\}/g, (match, id: string) =>
    values.has(id) ? escapeHtml(values.get(id)!) : match,
  );
  return {
    to,
    replyTo,
    subject: plainText(form.subject).replace(/[\r\n]+/g, " ").slice(0, 200) || "Kontaktformular",
    html,
  };
}
