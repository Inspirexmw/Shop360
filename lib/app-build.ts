// Build identity for the legacy Shop360 client. The client sends this with every state
// write, so a tab loaded before a deploy cannot save payloads in an old shape.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

let cached: string | null = null;

export function getAppBuild(): string {
  if (cached) return cached;
  const dir = path.join(process.cwd(), "legacy");
  const hash = crypto.createHash("sha256");
  const meta = fs.readFileSync(path.join(dir, "meta.json"));
  hash.update("meta\0").update(meta);
  hash.update("body\0").update(fs.readFileSync(path.join(dir, "body.html")));
  const scripts = (JSON.parse(meta.toString("utf-8")) as { scripts: { file: string }[] }).scripts;
  for (const s of scripts) {
    hash.update("script:" + s.file + "\0").update(fs.readFileSync(path.join(dir, "scripts", s.file)));
  }
  cached = hash.digest("hex").slice(0, 16);
  return cached;
}
