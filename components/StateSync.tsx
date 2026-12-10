"use client";

import { useEffect, useRef, useState } from "react";
import {
  createRealtimeClient,
  type LiveQuerySnapshot,
  type LiveQueryState,
  type MaterializedLiveQuerySubscription,
  type RealtimeClient,
  type SealedLiveQuery,
} from "@neon/realtime/client";
import { drizzleParsers } from "@neon/realtime-drizzle/client";

type RevisionRow = { id: string; version: number; updated_at: Date };

type StateBridge = {
  // Current authoritative version the legacy app has loaded.
  getVersion: () => number;
  // Applies a newer server version, but only when this tab is safe to update.
  applyRemote: (version: number, updatedAt?: string | null) => boolean;
};

type Props = {
  url: string | null;
  dbLabel: string;
  userId: string;
};

const RENEW_EARLY_MS = 10_000;
const RETRY_MS = 1_000;
const MAX_RESUBSCRIBES = 3;

// Push is the low-latency path when Neon Realtime is configured. The poll is a
// tiny version-only read: fast when there is no working push, slow once push is
// live. This is also the only sync path for local Postgres.
const POLL_FAST_MS = 5_000;
const POLL_SAFETY_MS = 60_000;
const POLL_JITTER_MS = 1_000;
const POLL_TIMEOUT_MS = 8_000;
const APPLY_DEBOUNCE_MS = 300;

// A page can outlive its session. Once we see a 401, stop asking the server for
// anything; a full reload sends an expired page to sign-in.
let signedOut = false;

async function fetchSealed(userId: string): Promise<SealedLiveQuery<RevisionRow>> {
  const res = await fetch("/api/realtime/state", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ userId }),
    cache: "no-store",
  });
  if (res.status === 401) {
    signedOut = true;
    window.location.reload();
    throw new Error("Signed out");
  }
  if (!res.ok) throw new Error(`Could not open live sync (${res.status})`);
  return (await res.json()) as SealedLiveQuery<RevisionRow>;
}

function renewBeforeExpiry<Row>(
  subscription: MaterializedLiveQuerySubscription<Row>,
  sealed: SealedLiveQuery<Row>,
  refresh: () => Promise<SealedLiveQuery<Row>>,
  isStopped: () => boolean,
): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;

  function schedule(delay: number) {
    clearTimeout(timer);
    if (!stopped && !isStopped()) timer = setTimeout(renew, delay);
  }

  function renew() {
    void (async () => {
      let next: SealedLiveQuery<Row>;
      try {
        next = await refresh();
      } catch {
        schedule(RETRY_MS);
        return;
      }
      schedule(Math.max(0, next.expiresAt - Date.now() - RENEW_EARLY_MS));
      try {
        await subscription.renew(next);
      } catch {
        // A terminal error is reported by onStateChange, which resubscribes.
      }
    })();
  }

  schedule(Math.max(0, sealed.expiresAt - Date.now() - RENEW_EARLY_MS));
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

function syncLabel(status: string, dbLabel: string): string {
  if (status === "live") return `LIVE · Synced to ${dbLabel}`;
  if (status === "stale" || status === "connecting") return `Reconnecting · ${dbLabel}`;
  if (status === "error") return `Live sync paused · ${dbLabel}`;
  return `LIVE · Auto-refresh · ${dbLabel}`;
}

function bridge(): StateBridge | undefined {
  return (window as Window & { __shop360Sync?: StateBridge }).__shop360Sync;
}

export default function StateSync({ url, dbLabel, userId }: Props) {
  const [status, setStatus] = useState("off");
  const pushLive = useRef(false);

  useEffect(() => {
    document.querySelectorAll<HTMLElement>('#shop360-root [data-mode="sync"]').forEach((el) => {
      el.textContent = syncLabel(status, dbLabel);
    });
  }, [status, dbLabel]);

  useEffect(() => {
    if (signedOut) return;

    let stopped = false;
    let subscription: MaterializedLiveQuerySubscription<RevisionRow> | null = null;
    let stopRenewing: () => void = () => {};
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let pollTimer: ReturnType<typeof setTimeout> | undefined;
    let applyTimer: ReturnType<typeof setTimeout> | undefined;
    let pendingVersion = -1;
    let pendingUpdatedAt: string | null = null;
    let resubscribes = 0;
    let resubscribing = false;

    const client: RealtimeClient | null = url
      ? createRealtimeClient({ url, parsers: { ...drizzleParsers } })
      : null;

    // Coalesce a burst of changes into one reload. Keep the newest version even
    // if an older snapshot arrives later during a reconnect.
    function queueApply(version: number, updatedAt: string | null) {
      if (!Number.isFinite(version) || version <= pendingVersion) return;
      pendingVersion = version;
      pendingUpdatedAt = updatedAt;
      if (applyTimer) return;
      applyTimer = setTimeout(() => {
        applyTimer = undefined;
        if (stopped || pendingVersion < 0) return;
        const nextVersion = pendingVersion;
        const nextUpdatedAt = pendingUpdatedAt;
        pendingVersion = -1;
        pendingUpdatedAt = null;
        bridge()?.applyRemote(nextVersion, nextUpdatedAt);
      }, APPLY_DEBOUNCE_MS);
    }

    async function pollOnce() {
      if (stopped || signedOut || document.visibilityState !== "visible" || !navigator.onLine) return;
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), POLL_TIMEOUT_MS);
      try {
        const res = await fetch("/api/state/revision", { cache: "no-store", signal: controller.signal });
        if (res.status === 401) {
          signedOut = true;
          window.location.reload();
          return;
        }
        if (!res.ok) return;
        const json = (await res.json()) as { version?: unknown; updatedAt?: unknown };
        if (typeof json.version === "number") {
          queueApply(json.version, typeof json.updatedAt === "string" ? json.updatedAt : null);
        }
      } catch {
        // A transient failure is covered by the next poll; never pile up requests.
      } finally {
        clearTimeout(timeout);
      }
    }

    function schedulePoll() {
      clearTimeout(pollTimer);
      if (stopped) return;
      const base = pushLive.current ? POLL_SAFETY_MS : POLL_FAST_MS;
      const delay = base + Math.floor(Math.random() * POLL_JITTER_MS);
      pollTimer = setTimeout(() => {
        void pollOnce().finally(schedulePoll);
      }, delay);
    }

    function onVisible() {
      if (document.visibilityState !== "visible") return;
      void pollOnce().finally(schedulePoll);
    }

    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onVisible);

    function applySnapshot(snapshot: LiveQuerySnapshot<RevisionRow>) {
      if (stopped || !snapshot.data) return;
      // Only trust an authoritative result. Stale rows during a reconnect can
      // be older than what this tab already saved.
      if (snapshot.status !== "live" && snapshot.status !== "stale") return;
      const row = snapshot.data[0];
      const version = row ? Number(row.version) : 0;
      queueApply(
        Number.isFinite(version) ? version : 0,
        row?.updated_at instanceof Date ? row.updated_at.toISOString() : null,
      );
    }

    async function subscribe() {
      if (!client) return;
      const sealed = await fetchSealed(userId);
      if (stopped) return;
      const next = client.subscribe(sealed);
      subscription = next;
      next.onChange(applySnapshot);
      next.onStateChange((state: LiveQueryState) => {
        if (stopped) return;
        pushLive.current = state.status === "live";
        setStatus(state.status);
        // Change poll cadence as soon as push health changes.
        schedulePoll();
        if (state.status !== "error" || resubscribing || resubscribes >= MAX_RESUBSCRIBES) return;
        // An error is final. Retry with a fresh capability a few times, then
        // leave the fast poll to keep the tab up to date.
        resubscribes += 1;
        resubscribing = true;
        retryTimer = setTimeout(() => {
          void resubscribe();
        }, RETRY_MS * resubscribes);
      });
      stopRenewing = renewBeforeExpiry(
        next,
        sealed,
        () => fetchSealed(userId),
        () => stopped,
      );
    }

    async function resubscribe() {
      if (stopped || signedOut) return;
      stopRenewing();
      subscription?.unsubscribe();
      subscription = null;
      try {
        await subscribe();
      } catch {
        setStatus("error");
      } finally {
        resubscribing = false;
      }
    }

    if (url) void subscribe().catch(() => {
      if (!stopped) setStatus("error");
    });
    else setStatus("off");

    // Check once at startup, then keep polling. The bridge ignores a version we
    // already have, so this cannot overwrite the initial load.
    void pollOnce().finally(schedulePoll);

    return () => {
      stopped = true;
      clearTimeout(retryTimer);
      clearTimeout(pollTimer);
      clearTimeout(applyTimer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", onVisible);
      stopRenewing();
      subscription?.unsubscribe();
      client?.close();
    };
  }, [url, userId]);

  return null;
}
