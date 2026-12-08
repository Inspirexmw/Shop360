import fs from "node:fs";
import path from "node:path";
import FlowManager from "@/components/FlowManager";
import { getRbacPolicy } from "@/lib/role-store";
import { getAppBuild } from "@/lib/app-build";

const legacyDir = path.join(process.cwd(), "legacy");

export const dynamic = "force-dynamic";

export default async function Page() {
  const policy = await getRbacPolicy();
  const meta = JSON.parse(
    fs.readFileSync(path.join(legacyDir, "meta.json"), "utf-8"),
  ) as { scripts: { file: string; id: string | null }[] };

  const markup = fs.readFileSync(path.join(legacyDir, "body.html"), "utf-8");

  // The build id goes first so every later script and save request can read it.
  const scripts = [
    { id: "shop360-build", code: `window.SHOP360_BUILD=${JSON.stringify(getAppBuild())};` },
    ...meta.scripts.map((s) => ({
      id: s.id,
      code: fs.readFileSync(path.join(legacyDir, "scripts", s.file), "utf-8"),
    })),
  ];

  return <FlowManager markup={markup} scripts={scripts} policy={policy} />;
}
