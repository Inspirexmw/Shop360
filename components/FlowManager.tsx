"use client";

import { useEffect, useState } from "react";
import LoadScreen from "@/components/LoadScreen";
import AuthScreen from "@/components/AuthScreen";
import Shop360App from "@/components/Shop360App";
import StateSync from "@/components/StateSync";
import type { RbacPolicy } from "@/lib/roles";
import type { DbInfo } from "@/lib/db-info";

type FlowStep = "load" | "auth" | "dashboard";
type SessionUser = { id: string; email: string; name: string; role: string };

export default function FlowManager({
  markup,
  scripts,
  policy,
  dbInfo,
  realtimeUrl,
}: {
  markup: string;
  scripts: { id: string | null; code?: string; src?: string }[];
  policy: RbacPolicy;
  dbInfo: DbInfo;
  realtimeUrl: string | null;
}) {
  const [step, setStep] = useState<FlowStep>("load");
  const [user, setUser] = useState<SessionUser | null>(null);

  // The session lives in an httpOnly cookie. /api/auth/me restores it without any token in browser storage.
  // The business state is requested in the same round trip. The legacy loader uses this
  // response when the session is valid, and fetches again if it was a 401 (e.g. after sign-in).
  useEffect(() => {
    const w = window as Window & { __shop360StatePrefetch?: Promise<Response | null> };
    if (!w.__shop360StatePrefetch) {
      w.__shop360StatePrefetch = fetch("/api/state", { cache: "no-store" }).catch(() => null);
    }
    fetch("/api/auth/me", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => (j?.user ? (j.user as SessionUser) : null))
      .catch(() => null)
      .then((u) => {
        if (u) {
          setUser(u);
          setStep("dashboard");
        } else {
          setStep("auth");
        }
      });
  }, []);

  if (step === "load") return <LoadScreen dbInfo={dbInfo} />;
  if (step === "auth")
    return <AuthScreen onLogin={(u: SessionUser) => { setUser(u); setStep("dashboard"); }} />;
  return (
    <>
      <Shop360App markup={markup} scripts={scripts} user={user} policy={policy} dbInfo={dbInfo} />
      {user && <StateSync url={realtimeUrl} dbLabel={dbInfo.label} userId={user.id} />}
    </>
  );
}
