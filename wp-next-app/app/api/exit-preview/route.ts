import { NextResponse } from "next/server";
import { draftMode } from "next/headers";
import { PREVIEW_COOKIE, safeRedirectPath } from "@/lib/preview/security";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const path = safeRedirectPath(searchParams.get("path"));

  (await draftMode()).disable();

  const response = NextResponse.redirect(new URL(path, process.env.NEXT_PUBLIC_BASE_URL ?? request.url));
  response.cookies.delete(PREVIEW_COOKIE);
  return response;
}
