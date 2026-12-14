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

import { NextResponse } from "next/server";
import { print } from "graphql/language/printer";
import { Resend } from "resend";
import { fetchGraphQL } from "@/utils/fetchGraphQL";
import { NpContactFormQuery } from "@/queries/general/NpContactformQuery";
import type { NpContactForm } from "@/types/GraphQL API";
import {
  InvalidSubmission,
  buildContactEmail,
  normalizeValues,
  validateAttachments,
} from "@/lib/contact/email";

export const dynamic = "force-dynamic";

/**
 * Versendet ein Kontaktformular. Der Client schickt nur { formId, formValues, attachment };
 * Empfänger und Vorlage stammen aus dem veröffentlichten Formular in WordPress.
 */
export async function POST(request: Request) {
  const apiKey = process.env.RESEND_API_KEY;
  const sender = process.env.MAIL_FROM;
  if (!apiKey || !sender) {
    return NextResponse.json({ success: false, message: "E-Mail-Versand ist nicht konfiguriert" }, { status: 503 });
  }

  let body: { formId?: unknown; formValues?: unknown; attachment?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ success: false, message: "Ungültige Anfrage" }, { status: 400 });
  }

  const formId = typeof body.formId === "string" || typeof body.formId === "number" ? String(body.formId) : "";
  if (!/^\d+$/.test(formId)) {
    return NextResponse.json({ success: false, message: "Ungültiges Formular" }, { status: 400 });
  }

  try {
    const values = normalizeValues(body.formValues);
    const attachments = validateAttachments(body.attachment);

    // Nur veröffentlichte Formulare, unabhängig von einem Vorschau-Cookie.
    const { npContactForm } = await fetchGraphQL<NpContactForm>(print(NpContactFormQuery), { id: formId, preview: false });
    if (!npContactForm) {
      return NextResponse.json({ success: false, message: "Formular nicht gefunden" }, { status: 404 });
    }

    const email = buildContactEmail(npContactForm, values);
    const result = await new Resend(apiKey).emails.send({
      from: sender,
      to: email.to,
      replyTo: email.replyTo,
      subject: email.subject,
      html: email.html,
      attachments,
    });
    if (result.error) {
      console.error("E-Mail-Versand fehlgeschlagen:", result.error.name);
      return NextResponse.json({ success: false, message: "Fehler beim Versenden der E-Mail" }, { status: 502 });
    }
    return NextResponse.json({ success: true, message: "E-Mail erfolgreich versendet!" });
  } catch (error) {
    if (error instanceof InvalidSubmission) {
      return NextResponse.json({ success: false, message: error.message }, { status: 400 });
    }
    console.error("E-Mail-Versand fehlgeschlagen:", error instanceof Error ? error.message : "unbekannt");
    return NextResponse.json({ success: false, message: "Fehler beim Versenden der E-Mail" }, { status: 500 });
  }
}
