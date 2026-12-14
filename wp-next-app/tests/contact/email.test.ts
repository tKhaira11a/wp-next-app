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

import { describe, expect, it } from "vitest";
import {
  InvalidSubmission,
  LIMITS,
  buildContactEmail,
  normalizeValues,
  parseAddressList,
  validateAttachments,
} from "@/lib/contact/email";
import { safeRedirectPath, secretsMatch } from "@/lib/preview/security";

const form = {
  from: "<p>{email-1}</p>",
  to: "<p>info@example.com, sales@example.com</p>",
  subject: "<p>Neue Anfrage</p>",
  message: "<p>Name: {name-1}</p><p>Mail: {email-1}</p><p>{unbekannt}</p>",
};

describe("Kontaktformular-Mail", () => {
  it("nimmt Empfänger nur aus dem Formular", () => {
    const mail = buildContactEmail(form, normalizeValues({ "text_name-1": "Ada", "email_email-1": "ada@example.com" }));
    expect(mail.to).toEqual(["info@example.com", "sales@example.com"]);
    expect(mail.subject).toBe("Neue Anfrage");
    expect(mail.html).toBe("<p>Name: Ada</p><p>Mail: ada@example.com</p><p>{unbekannt}</p>");
  });

  it("escapt Feldwerte (keine HTML-Injection in die Mail)", () => {
    const mail = buildContactEmail(form, normalizeValues({ "text_name-1": '<a href="https://evil">x</a>' }));
    expect(mail.html).toContain("&lt;a href=&quot;https://evil&quot;&gt;x&lt;/a&gt;");
    expect(mail.html).not.toContain("<a ");
  });

  it("ignoriert Objekte als Feldwerte und begrenzt Länge/Anzahl", () => {
    expect(normalizeValues({ "text_a": { x: 1 }, "checkbox_b": true }).get("b")).toBe("true");
    expect(normalizeValues({ "text_a": { x: 1 } }).has("a")).toBe(false);
    expect(() => normalizeValues({ "text_a": "x".repeat(LIMITS.valueLength + 1) })).toThrow(InvalidSubmission);
    expect(() => normalizeValues(null)).toThrow(InvalidSubmission);
  });

  it("prüft Anhänge", () => {
    expect(validateAttachments(undefined)).toEqual([]);
    expect(validateAttachments([{ content: "YQ==", filename: "../a\\b.txt", contentType: "text/plain" }])[0].filename).toBe(".._a_b.txt");
    expect(() => validateAttachments(Array(LIMITS.attachments + 1).fill({ content: "", filename: "a" }))).toThrow(InvalidSubmission);
    expect(() => validateAttachments([{ content: "x".repeat(LIMITS.attachmentBytes + 1), filename: "a" }])).toThrow(InvalidSubmission);
  });

  it("filtert ungültige Adressen und Header-Injection", () => {
    expect(parseAddressList("a@example.com\nBcc: b@example.com")).toEqual(["a@example.com", "b@example.com"]);
    expect(parseAddressList("kein-mail")).toEqual([]);
    const mail = buildContactEmail({ ...form, subject: "Hallo\r\nBcc: x@y.de" }, new Map());
    expect(mail.subject).not.toMatch(/[\r\n]/);
  });

  it("ohne gültigen Empfänger wird nicht gesendet", () => {
    expect(() => buildContactEmail({ ...form, to: "" }, new Map())).toThrow();
  });
});

describe("Vorschau-Sicherheit", () => {
  it("lässt nur interne Pfade als Redirect zu", () => {
    expect(safeRedirectPath("/ueber-uns/")).toBe("/ueber-uns/");
    expect(safeRedirectPath("//evil.example")).toBe("/");
    expect(safeRedirectPath("/\\evil.example")).toBe("/");
    expect(safeRedirectPath("https://evil.example")).toBe("/");
    expect(safeRedirectPath("@evil.example")).toBe("/");
    expect(safeRedirectPath(null)).toBe("/");
  });

  it("vergleicht Secrets korrekt", () => {
    expect(secretsMatch("abc", "abc")).toBe(true);
    expect(secretsMatch("abd", "abc")).toBe(false);
    expect(secretsMatch("ab", "abc")).toBe(false);
    expect(secretsMatch("abc", undefined)).toBe(false);
    expect(secretsMatch(null, "abc")).toBe(false);
  });
});
