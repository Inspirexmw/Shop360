import fs from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import { getAppBuild } from "@/lib/app-build";

// Serves the legacy client scripts as cacheable files. The URL carries the build id,
// which changes whenever any legacy source changes, so the browser can cache each file
// for a year without ever running stale code for the current build.
const legacyDir = path.join(process.cwd(), "legacy");
const cache = new Map<string, string>();

function allowedFiles(): Set<string> {
  const meta = JSON.parse(fs.readFileSync(path.join(legacyDir, "meta.json"), "utf-8")) as {
    scripts: { file: string }[];
  };
  return new Set(meta.scripts.map((s) => s.file));
}

export async function GET(_req: Request, ctx: { params: Promise<{ build: string; file: string }> }) {
  const { build, file } = await ctx.params;
  if (!allowedFiles().has(file)) {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }
  let body = cache.get(file);
  if (body === undefined) {
    body = fs.readFileSync(path.join(legacyDir, "scripts", file), "utf-8");
    if (process.env.NODE_ENV === "production") cache.set(file, body);
  }
  return new NextResponse(body, {
    headers: {
      "Content-Type": "application/javascript; charset=utf-8",
      // A stale build URL still gets the current file, but it must not be cached under its old key.
      "Cache-Control": build === getAppBuild() ? "public, max-age=31536000, immutable" : "no-store",
    },
  });
}
