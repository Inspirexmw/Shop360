"use client";

import { useEffect } from "react";
import { normalizeRole, type RbacPolicy } from "@/lib/roles";
import type { DbInfo } from "@/lib/db-info";

type LegacyScript = { id: string | null; code?: string; src?: string };
type RbacWindow = Window & {
  SHOP360_ROLE?: string;
  SHOP360_RBAC?: RbacPolicy;
  SHOP360_ROLE_LABELS?: Record<string, string>;
  SHOP360_PAGE?: string;
  SHOP360_INTENT?: string;
};

// Runs the original Shop360 scripts once, in their original document order.
// Classic scripts share the global scope, so the functions and globals they declare
// remain available to the inline onclick="..." handlers in the markup.
let scriptsStarted = false;

// Copy in the legacy markup mentions Neon hard-coded. These are the slots that
// must follow whichever database the server is actually connected to.
const DB_TEXT: Record<string, (label: string) => string> = {
  sync: (label) => `LIVE · Synced to ${label}`,
  sidebar: (label) => `Connected to ${label}. Data syncs across devices.`,
  settings: (label) =>
    `Business records are saved to ${label} and sync across devices. Team accounts and permissions are managed by the business owner under Team & access. Download regular backups to protect your data.`,
  footer: (label) => `Connected to ${label}`,
};

export default function Shop360App({
  markup,
  scripts,
  user,
  policy,
  dbInfo,
}: {
  markup: string;
  scripts: LegacyScript[];
  user: { id: string; email: string; name: string; role: string } | null;
  policy: RbacPolicy;
  dbInfo: DbInfo;
}) {
  // Replace the static database copy in the legacy markup with the configured
  // database description. Runs before the legacy scripts are injected.
  useEffect(() => {
    document.querySelectorAll<HTMLElement>("#shop360-root [data-mode]").forEach((el) => {
      const render = el.dataset.mode ? DB_TEXT[el.dataset.mode] : undefined;
      if (render) el.textContent = render(dbInfo.label);
    });
  }, [dbInfo.label]);

  useEffect(() => {
    const w = window as RbacWindow;
    const role = user ? normalizeRole(user.role, policy.roles) : "cashier";
    w.SHOP360_ROLE = role;
    w.SHOP360_RBAC = policy;
    w.SHOP360_ROLE_LABELS = policy.labels;
    w.SHOP360_PAGE = "dashboard";
    w.SHOP360_INTENT = "general";
    document.body.dataset.shop360Role = role;

    if (scriptsStarted) return;
    scriptsStarted = true;
    for (const s of scripts) {
      const el = document.createElement("script");
      if (s.id) el.id = s.id;
      if (s.src) {
        // Dynamically inserted scripts run as soon as they load unless async is off.
        // Turning it off keeps the original document order.
        el.src = s.src;
        el.async = false;
      } else {
        el.textContent = s.code ?? "";
      }
      document.body.appendChild(el);
    }
    if (user) {
      const nameEl = document.getElementById("userName");
      const roleEl = document.getElementById("userRole");
      if (nameEl) nameEl.textContent = user.name;
      if (roleEl) roleEl.textContent = policy.labels[role] || role;
    }
  }, [scripts, user, policy]);

  return (
    <div
      id="shop360-root"
      style={{ display: "contents" }}
      suppressHydrationWarning
      dangerouslySetInnerHTML={{ __html: markup }}
    />
  );
}
