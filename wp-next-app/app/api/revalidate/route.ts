import { NextRequest, NextResponse } from "next/server";
import { revalidatePath, revalidateTag } from "next/cache";
import { secretsMatch } from "@/lib/preview/security";

export async function PUT(request: NextRequest) {
  if (!secretsMatch(request.headers.get("X-Headless-Secret-Key"), process.env.HEADLESS_SECRET)) {
    return NextResponse.json({ message: "Invalid secret" }, { status: 401 });
  }

  let paths: unknown = [];
  let tags: unknown = [];
  try {
    const requestBody = await request.text();
    ({ paths = [], tags = [] } = requestBody ? JSON.parse(requestBody) : {});
  } catch {
    return NextResponse.json({ message: "Invalid JSON" }, { status: 400 });
  }

  const pathList = Array.isArray(paths) ? paths.filter((p): p is string => typeof p === "string") : [];
  const tagList = Array.isArray(tags) ? tags.filter((t): t is string => typeof t === "string") : [];

  try {
    pathList.forEach((path) => revalidatePath(path));
    tagList.forEach((tag) => revalidateTag(tag));
    return NextResponse.json({
      revalidated: pathList.length + tagList.length > 0,
      now: Date.now(),
      paths: pathList,
      tags: tagList,
    });
  } catch {
    return NextResponse.json({ message: "Error revalidating paths or tags" }, { status: 500 });
  }
}
