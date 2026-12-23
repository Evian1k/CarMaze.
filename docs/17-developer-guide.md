# CarMaze developer guide

Use the [project map](03-project-structure.md#trace-a-request) to find the screen and server handler for a feature.

## Local development

Run these commands from the repository root with Bun installed. This example creates a temporary SQLite database for demo data. Keep the terminal open for the server.

```bash
bun install --frozen-lockfile
bun run db:generate
db_dir=$(mktemp -d) || exit 1
touch "$db_dir/carmaze.db"
export DATABASE_URL="file:$db_dir/carmaze.db"
bun run db:deploy
bun run dev
```

Open [localhost:3000](http://localhost:3000). The development startup script seeds demo accounts when the database has no users. To reuse the database after closing the terminal, save the value of `DATABASE_URL` before exiting.

### Before opening a pull request

Run these checks from the project root. The health tests simulate both database outcomes without starting a server.

```bash
bun test verification/health.test.ts
bun run lint
bunx tsc --noEmit
```

The [CI workflow](../.github/workflows/ci.yml) also checks migration drift, starts a server for the live security suite and builds the production app. Run the live suite only against a disposable local database because it changes test data.

## Making a database change

1. Edit `prisma/schema.prisma` (keep conventions: `Minor` money, String enums + comment, JSON-as-String, event tables).
2. `bun run db:generate && bun run db:migrate` (author the migration with `prisma migrate dev`; **back up `db/custom.db` first**). Production applies it with `bun run db:deploy`. `db:push` remains DEV-ONLY.
3. Grep for literal status strings you introduced/renamed across `src/` (SQLite has no enum guard): `rg "PENDING_REVIEW" src/`.
4. If you added a workflow state, extend the matching `*Event` writes and the UI badge maps (e.g. `VEHICLE_STATUS_LABELS` in `src/shared/format.ts`).

Example — adding a "vehicle.inspection" flag:
```prisma
model Vehicle { … inspectedAt DateTime? }
```
then `bun run db:migrate` (migration), then surface it in `GET /api/admin/listings` and the listings table UI.

## Adding a new API endpoint

Use the [saved vehicles handler](../src/app/api/saved-vehicles/route.ts) as a working example.

1. Create `src/app/api/<resource>/route.ts` and export a method such as `GET` or `POST`. Wrap it with [`route()`](../src/backend/api.ts) for consistent errors and request context.
2. For private data, get the caller with `requireUser()`. Scope database queries to the caller and check organization membership where applicable.
3. Validate request bodies with `parseBody` and a Zod schema. Return stable error codes for rejected operations.
4. Apply the relevant demo restrictions, rate limits and audit events. Keep payment and verification state changes in their authorized handlers.
5. Test a successful request and a rejected request. For private resources, include a caller who lacks access.

## Adding a frontend page / view

1. Create `src/frontend/views/my-feature/index.tsx` (`'use client'`).
2. Register it in `src/app/page.tsx`: `'my-feature': dynamic(() => import('@/frontend/views/my-feature'), { ssr: false, loading })`.
3. If role-gated, add to `VIEW_GUARDS` in `src/frontend/lib/view-guard.ts` (UX only — enforce server-side too).
4. Add navigation where appropriate: `NAV` in `src/frontend/components/layout/app-shell.tsx`, the command palette, and (mobile) tabbar — keep the palette/menu consistency noted in Part 20.
5. Fetch with `apiGet/apiSend` (`src/frontend/lib/client.ts`); toasts via `sonner`; skeletons for loading; explicit error + empty states.

## Adding a dashboard feature (DealerOS/GarageOS/Admin)

Dashboards are tab-keyed views: `#/dealer?tab=inventory`. Add a tab key to the view's tab list + role filter, render your component, and deep-link with `navigate('dealer?tab=inventory')`. Follow the existing patterns: StatCards for counts, tables on desktop/cards on mobile, AlertDialogs for destructive actions, `?order=<id>`-style deep links for notifications.

## Adding a new role

1. Add the constant to `ROLE` in `src/backend/auth.ts` (CSV storage needs no migration).
2. Decide staff vs business: if staff, add to `STAFF_ROLES` and to the admin tab-role map (`TAB_ROLES` in `src/frontend/views/admin/index.tsx`) + endpoint guards.
3. Create the grant path (application approval / invitation) — **never** a self-service role field.
4. Add view guards + UI conditions; extend `dashboardFor()` for the access-denied "way back".
5. Extend `verification/security-tests.ts` with deny cases (other roles must get 403).

## Adding permissions to an existing role

Two places: `requireRole(...)` calls at endpoints (platform roles) and the `roleCan` matrix in `src/backend/supply.ts` (supply actions) / local membership-role checks (e.g. `requireGarageAdmin`). Change the server first; mirror the change in the UI's permission mirrors (they are courtesies, not the boundary).

## Adding a payment integration

- Model it after `src/backend/mpesa.ts`: a config reader that **throws** when env is missing, `providerConfigured()`, an initiate function, a callback parser.
- Add a webhook route that: verifies a signature (fail-closed in production), matches your attempt/authorization record, is idempotent, validates amounts, then calls `activatePaidInvoice(...)` or the equivalent single activation path. Never mark money states from the initiate response.
- Register the provider in `PaymentAttempt.provider` / `PaymentAuthorization.provider` value sets and the admin ops/revenue views.

## Adding an AI feature

Copy `src/app/api/ai/listing-assistant/route.ts`: dynamic SDK import → strict system prompt (anti-hallucination) → `extractJson` → **validate/whitelist every field** before touching the DB → `AiUsage` logging on success/failure → 503 on provider failure → rate limit. UI: `src/frontend/components/ai/*` with the shared `AiDisclaimer`/`AiPanel`.

## Debugging errors

1. `dev.log` — `console.error('[api]', e)` prints full stacks; route name in the fetch URL.
2. Browser: network tab for `{error: CODE, message}` — codes are stable and greppable: `rg "CODE" src/`.
3. State machines: find the action handler (e.g. `rg "INVALID_TRANSITION" src/app/api`) to see allowed from-states.
4. Data: `bunx prisma studio` for a GUI over SQLite.
5. Blank screen: `page.tsx` BootScreen/error boundary; check `dev.log` for hydration/chunk errors (the boundary auto-reloads once on chunk failures).

## Deploying changes

```bash
bun run lint && bunx tsc --noEmit     # gates
bun run build                          # standalone build
bun run start                          # serve :3000 (logs → server.log)
```
With schema changes: back up `db/custom.db` → `bun run db:migrate` → then build/start. Production DBs only ever receive `bun run db:deploy`. Set production env (`AUTH_SECRET`, MPESA_*) and ensure `MPESA_CALLBACK_URL` is reachable.

## Rolling back a failed deployment

1. Restart the previous standalone build directory (they are self-contained).
2. If the DB was pushed: restore the `db/custom.db` backup taken before the push (schema-forward changes usually tolerate old builds; schema-backward changes require the backup).
3. Rotate `AUTH_SECRET` only if compromise is suspected (invalidates all sessions — that is the point).
