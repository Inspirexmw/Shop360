# Shop360 — Next.js 15 port

Next.js 15 (App Router) port of `Shop360_Latest 5.html`.

## Run

```bash
npm install
npm run dev      # development, http://localhost:3000
npm run build && npm start   # production
```

## What is where

- `app/globals.css` — all 21 original `<style>` blocks, concatenated verbatim in their original order. No style rule was changed.
- `legacy/body.html` — the original `<body>` markup with all `<style>` and `<script>` tags removed.
- `legacy/scripts/*.js` — the legacy inline scripts, run in the order listed in `legacy/meta.json` (`05-rbac.js` applies role-based visibility).
- `app/layout.tsx` — `<html data-app-version="68">`, `<body data-version="V89" data-stage="3.1">`, page title.
- `app/page.tsx` — reads the legacy files on the server, renders the load → auth → dashboard flow.
- `components/Shop360App.tsx` — client component that injects the markup and runs the scripts once after mount.

The app connects to the PostgreSQL database in `DATABASE_URL` (Neon in production, a local database for development). State is persisted server-side via `/api/state`, not `localStorage`. The database name/type shown in the UI is derived from that URL, so the dashboard, sidebar, settings and loading screen always reflect the connected database.

## Accounts and access control

Public sign-up is disabled. The first owner is bootstrapped once with `SETUP_KEY` set on the server:

```bash
curl -X POST http://localhost:3000/api/setup \
  -H 'Content-Type: application/json' \
  -d '{"setupKey":"<SETUP_KEY>","name":"Owner","email":"owner@shop.com","password":"..."}'
```

After that, only the owner creates and manages accounts under **Team & access** (`/api/admin/users`). Roles are stored in `users.role`; `finance` is the canonical name for finance/accounts staff. Apply `db/migrations/0002_rbac_roles.sql` to normalise existing `employee` accounts to `cashier`.

### Account-created email (Resend)

When the owner creates an account, `lib/email.ts` sends the new user their email, password and role through Resend. Email is optional and non-blocking: account creation still succeeds if it is not configured or Resend fails.

```bash
RESEND_API_KEY=re_...                          # when omitted, sending is skipped and logged
RESEND_FROM_EMAIL="Shop360 <no-reply@your-domain>"  # verified sender; defaults to Resend's onboarding address
APP_URL=https://your-shop360-domain            # optional, used for the sign-in link
```

The create response includes `email: { sent, status }`, and the Team & access toast tells the owner whether to share credentials manually.

### Audit trail and user attribution

Apply `db/migrations/0003_audit_trail.sql` to create the append-only `audit_log` table. Every `/api/state` save is diffed server-side (`lib/audit.ts`): created records receive `userId`, `user`, `createdBy` and `createdAt`; changed records receive `userId`, `updatedBy` and `updatedAt`; and create/update/delete events are written with the authenticated actor (id, email, name, role), timestamp, intent and before/after snapshots. Settings changes, data erasure, sign-in/out, failed logins, password changes and owner user-management actions are also logged. Five failed logins for an email within 15 minutes are rate-limited.

Owners can read the trail with `GET /api/audit?entityType=sales&action=record.create&limit=100`. Audit rows keep actor details even if a user is later deleted, so history cannot be rewritten from the client. The client still supplies the whole state blob; attribution is stamped by the server from the session, not from the request body.

### Module access matrix

| Module | Owner / Admin | Manager | Cashier | Finance |
| --- | :---: | :---: | :---: | :---: |
| Dashboard | ✓ | ✓ | ✓ | ✓ |
| Point of Sale | ✓ | ✓ | ✓ | — |
| Inventory (products, stock, stocktake, import) | ✓ | ✓ | — | — |
| Sales & orders (payments, refunds, exchanges) | ✓ | ✓ | ✓ | — |
| Daily sales | ✓ | ✓ | — | ✓ |
| Stock log | ✓ | ✓ | — | — |
| Stock orders & suppliers | ✓ | ✓ | — | — |
| Customers & Lay-by | ✓ | ✓ | ✓ | — |
| Finance (cashbook, expenses, reconciliation, transfers) | ✓ | — | — | ✓ |
| Reports | ✓ | ✓ | — | ✓ |
| Team & access (create accounts, change roles) | ✓ | — | — | — |
| Settings (configuration, backup, erase data) | ✓ | — | — | — |
| My Account (own profile and password) | ✓ | ✓ | ✓ | ✓ |

Role checks are enforced on the API (`/api/state`, `/api/admin/users`, `/api/setup`) and reflected in the UI by `legacy/scripts/05-rbac.js`. Business writes carry an intent that the server validates against the role. Because all business data is stored in one JSON blob, per-record authorisation would require splitting `/api/state` into resource-specific endpoints.

## App state hot reload (Realtime + polling fallback)

Every signed-in browser watches `app_state.version`. A sale made in one browser reaches all the others without a manual reload, on **both** local PostgreSQL and Neon:

- With Neon Realtime configured, a push subscription is the primary, low-latency path. A version-only poll runs every ~60 seconds as a safety net for a change notification that Realtime does not deliver.
- With local PostgreSQL — or Neon without Realtime variables — the version-only poll runs every ~5 seconds instead. There is no need for a Realtime service to get hot reload.
- Polls are skipped while the tab is hidden or offline, have an 8-second timeout, never overlap, and are jittered. Refresh requests from push and poll are debounced into one reload, and the full business payload is only fetched when the version actually changes.

Configure the same Neon branch that `DATABASE_URL` points at:

```bash
NEON_REALTIME_SECRET=...      # server only — from the Neon Console
NEON_REALTIME_URL=wss://...   # not a secret; passed to the browser as a page prop
```

(`NEXT_PUBLIC_NEON_REALTIME_URL` is also honoured if you prefer the public-env convention.)

Enable Realtime on the branch (`neon realtime enable --allowed-origin <app origin>`), then restart the app. Push is only opened when `DATABASE_URL` points at Neon and the secret/URL are present; otherwise the version poll still hot-refreshes the app. The dashboard sync line reports `LIVE · Auto-refresh`, `Reconnecting`, `Live sync paused` or `LIVE · Synced to …`.

How it works:

- `POST /api/realtime/state` checks the session, then seals a fixed `SELECT id, version, updated_at FROM app_state ...` query. The browser never sees or controls the SQL. Renewals carry the user id the page loaded as; a session change returns 401 and the page reloads to sign-in.
- `GET /api/state/revision` is the tiny version-only read used by both paths (~5s without push, ~60s with a live push).
- On a new version, the client calls `load(0, true)` (quiet mode: no full-screen loading overlay) and `renderAll()`. It then re-fetches the authoritative payload through the normal authenticated `/api/state` route.

### Pending writes and stock safety

A remote change is **never** applied on top of an in-flight or queued local save:

1. While a write is pending, the incoming version is held, not loaded. The local optimistic stock snapshot stays intact for the request that is already on the wire.
2. Because every POST compares-and-swaps on `version`, that stale write is rejected with `409`. The existing "download unsynced changes" overlay keeps the snapshot for recovery; it is never silently overwritten by newer stock.
3. Once the tab is clean, the newest remote version is loaded and the UI re-rendered. POS checkout re-checks stock against the refreshed data before recording a sale, so two cashiers cannot both sell the last unit.
4. Sealed capabilities are kept in memory (never in URLs or browser storage), expire after ~60 seconds, and are renewed with the same query. A terminal subscription error retries a few times with a fresh capability, then falls back to the safety poll.

### Concurrent business writes

Ordinary business saves (sales, lay-bys, refunds, wallet, stock, orders, finance, settings) post to `POST /api/state/merge` instead of replacing the whole state blob. The browser sends both the state it loaded and its optimistic result; the server merges only the changed records into the current database state (`lib/state-merge.ts`): additions are appended, modified records are copied field-by-field, and stock/batch quantities are applied as **deltas**. Two cashiers can therefore sell at the same time: neither sale is lost, stock cannot be restored to an older value, and a limited role is no longer blamed for changes made by another session. Sale ids carry a short random suffix so two checkouts based on the same state cannot collide.

Bulk resets and unclassified saves still use the full-state path (`/api/state`), which now checks the version **before** deriving permissions, so a stale write produces a normal conflict instead of a false "role cannot change" error.

### Server-authoritative timestamps

Stock and activity events are stamped by the server on save (`lib/state-timestamps.ts`): new records get `serverTs`/`serverAt`, and new activity rows use the server clock for `ts`. This removes clock skew between cashiers and network latency from the ordering of the stock log. Client clocks are only used for the optimistic display until the save is confirmed.
