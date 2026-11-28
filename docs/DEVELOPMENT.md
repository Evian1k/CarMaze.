# CARMAZE — Developer Guide

**Canonical developer workflow.** This page covers prerequisites, setup, the script
surface, the verification suites and the coding conventions that keep the platform
consistent. It aligns with [README.md](../README.md) and does not replace the deep dives:
[17-developer-guide.md](17-developer-guide.md) (change recipes),
[03-project-structure.md](03-project-structure.md) (repository map),
[02-technology-stack.md](02-technology-stack.md) (stack inventory).

---

## 1. Prerequisites

Verified development requirements (also in [README.md](../README.md) §6):

| Requirement | Version | Why |
|---|---|---|
| Bun | **≥ 1.3** | Runtime and package manager (`bun run *`, `bun prisma/seed.ts`) |
| Node.js | ≥ 20 | Compatible runtime for Next.js |
| Disk | ~2 GB free | Dependencies, database, build output |
| Docker | not required | No containerised services in the dev loop |

---

## 2. Setup

```bash
# 1. Clone
git clone https://github.com/Evian1k/CarMaze.git
cd CarMaze

# 2. Install dependencies (frozen lockfile — reproducible installs)
bun install --frozen-lockfile

# 3. Configure environment
cp .env.example .env
# Edit .env — at minimum set AUTH_SECRET (openssl rand -base64 48).
# The app refuses to boot in production without it and warns loudly in development.

# 4. Initialise the database
bunx prisma generate          # regenerate the Prisma client
bunx prisma migrate deploy    # apply the versioned migrations (db:deploy)
bun prisma/seed.ts            # OPTIONAL: demo world — dev only, see §7 guard note

# 5. Create the first founder/admin account safely
bun run founder:create        # interactive; writes a FOUNDER_BOOTSTRAP audit row

# 6. Run the development server
bun run dev                   # http://localhost:3000 (logs tee'd to dev.log)
```

Notes:

- `bun run dev` first runs `scripts/ensure-critical-files.ts` (self-healing guard that
  restores any missing critical file from a tracked copy — restores only when the target is
  absent, never overwrites live edits) and `scripts/ensure-demo-data.ts`, then starts
  `next dev -p 3000` with output tee'd to `dev.log`.
- A fresh clone is a clean production tree: `.gitignore` excludes `.env`, databases,
  `data/` (uploads/quarantine) and `backups/`. Never copy a dev database into a production
  environment — production databases are created by `prisma migrate deploy` only.
- For long-lived dev sessions, `scripts/start-dev-daemon.py` double-forks the dev server so
  it survives session reaping (heap-capped).

---

## 3. Scripts (`package.json`)

| Script | Command | Purpose |
|---|---|---|
| `dev` | `ensure-critical-files` + `ensure-demo-data` + `next dev -p 3000` | Development server; logs tee'd to `dev.log` |
| `build` | `next build` + copy `.next/static` and `public/` into `.next/standalone/` | Production build (`output: "standalone"`); type errors **fail** the build (`ignoreBuildErrors: false`) |
| `start` | `NODE_ENV=production bun .next/standalone/server.js` | Production server; logs tee'd to `server.log` |
| `lint` | `eslint .` | Lint gate |
| `verify` | `lint` + `tsc --noEmit` + `verification/security-tests.ts` | CI-equivalent local gate — run before every commit |
| `db:generate` | `prisma generate` | Regenerate Prisma client after schema edits |
| `db:deploy` | `prisma migrate deploy` | Apply versioned migrations — **the only production database command** |
| `db:status` | `prisma migrate status` | Must print "Database schema is up to date" before any deploy |
| `db:migrate` | `prisma migrate dev` | Author a new migration (development) |
| `db:reset` | `prisma migrate reset` | Reset a dev database |
| `db:push` | `prisma db push --accept-data-loss` | **DEV-ONLY convenience** — must never touch a real database |
| `db:seed` | `bun prisma/seed.ts` | Rebuild the demo world (guarded; see §7) |
| `founder:create` | `bun scripts/create-founder.ts` | Mint the first FOUNDER account (refuses existing founder, duplicate email, demo data in DB, weak password; requires `FOUNDER_CONFIRM=YES`; password never logged) |
| `db:backup` | `bash scripts/backup-db.sh` | Timestamped gzip backup, 30-copy retention |

---

## 4. Verification suites (`verification/`)

All suites run against a **running local dev server** and use no mock data. The security
suite carries an isolation guard: it refuses to run with `NODE_ENV=production`, refuses
non-localhost targets, and verifies the target identifies as a healthy CARMAZE dev server
before touching anything (it is destructive to demo fixtures only).

| Suite | Command | What it covers |
|---|---|---|
| **Security / regression suite** | `bun verification/security-tests.ts` | The core gate. Live checks across demo-vs-real isolation, RBAC denials, cross-tenant isolation, the 9-check upload matrix (auth, magic-byte anti-spoof both directions, kind guard, size caps), verification-code lifecycle (expiry, attempt caps, single use), session revocation (`sessionVersion`), privacy export/erasure, payment fail-closed guards, OTP brute-force limits, suspended-org enforcement. It grew from 93 checks (9–10 Nov passes) to 119 (13 Nov final audit) to **139 passed / 0 failed** at the 15 Nov deployment readiness audit — the suite prints its own exact counts and exit code; never claim a pass without running it |
| **Spotlight suite** | `bun verification/spotlight-tests.ts` | Campaign approval/rejection lifecycle (advertisers cannot self-approve), media validation (format sniffing, video duration, poster requirement), server-authoritative rotation tested with configurable 1-minute slots (same slot for simultaneous visitors, refresh never restarts a window, fair rotation avoids consecutive same advertiser), honest payment (unpaid campaigns never display; unconfigured M-Pesa fails honestly 501), impression dedupe + click tracking, no-eligible-ad fallback |
| **Role coverage v2** | `bash verification/role-coverage-v2.sh` | Faithful role × section walk: signs in each of the 10 demo roles and hits the exact endpoints (incl. query params and resolved org ids) each view uses — customer, private-seller, showroom owner/staff, garage owner/staff, supplier owner, logistics owner, platform support, platform admin |
| **Workflow E2E** | `bun verification/workflow-e2e.ts` | 12 real-user production journeys with freshly registered accounts (no demo actors): dealer/garage/supplier/logistics applications → approval → org creation; listing submission → moderation → publication; enquiry → reply → close; service request → quote → booking; custody lifecycle incl. collection auth; consumer parts order with OTP dispatch; B2B purchase order with protected payment (honest 503 when unconfigured), inspection, release and settlement; logistics delivery with QR/OTP POD; role-based negatives woven throughout |
| **Load test** | `node verification/load-test.mjs [seconds-per-level]` | Read-only, non-destructive ladder — 20 → 100 → 500 → 1000 concurrent virtual users against four public endpoints (`/`, `/api/vehicles`, `/api/spotlight/current`, `/api/health`), measuring requests/sec, p50/p95/p99 latency and error rate per level, and sampling the server process RSS. Honesty note in the harness itself: results are only comparable per environment — run against `bun run start` (production build) for capacity evidence. Measured results published so far are in [SCALABILITY_ROADMAP.md](SCALABILITY_ROADMAP.md) |
| **Scanner-verdict harness** | `bun verification/upload-scanner-harness.ts` (with `CARMAZE_SCAN_CMD` pointing at `verification/test-scanner.sh`) | Proves the upload workflow's reaction to every malware-scanner verdict class: CLEAN → release, INFECTED → refuse + destroy, ERROR → fail-closed quarantine, quarantined bytes unreachable via both serving paths, expired evidence handling |
| **Clean-env / staging bootstrap** | `bun verification/verify-clean-env.ts` · `bun verification/verify-staging-bootstrap.ts` | Verify a fresh environment reproduces a clean database from migrations alone (no demo rows) and that founder bootstrap behaves on staging |

Convenience commands:

```bash
bun run verify                                   # lint + tsc + security suite
bash scripts/db-restore-test.sh                  # backup/restore drill (isolated copy)
bun run build && bun run start                   # production build + smoke
```

CI (`.github/workflows/ci.yml`) runs lint → `tsc --noEmit` → fresh ephemeral database
(`prisma migrate deploy` + seed) → throwaway dev server → security suite → production build
on every push and PR. Until the repository is pushed to GitHub, `bun run verify` is the same
gate locally.

---

## 5. Coding conventions

These rules are enforced by review and by the suites; several are structural (the app will
not behave correctly if bypassed).

1. **TypeScript strict.** `tsconfig.json` is strict; `next.config.ts` sets
   `ignoreBuildErrors: false`, so real type errors fail the build. `bunx tsc --noEmit` must
   stay clean.
2. **`route()` wrapper on every endpoint.** Never bypass `src/lib/api.ts` — it provides the
   request context, uniform error mapping (`ApiError` → status, `ZodError` → 400, unknown →
   500 `INTERNAL_ERROR`) and the guard helpers (`requireUser`, `requireRole`).
3. **zod validation at API boundaries.** Every mutating endpoint parses its body with
   `parseBody(req, schema)`; per-field issues produce `400 VALIDATION_ERROR`.
4. **Server-side entitlements.** Plan limits resolve from seeded Plan rows via
   `src/lib/entitlements.ts` (deny-by-default free tiers, 3-day grace before `PAST_DUE`) and
   are enforced server-side (e.g. `PLAN_LIMIT_REACHED` on breach). Never trust a client
   claim about what a subscription allows.
5. **Deny-by-default authorization.** Scope every query by the caller (user id / org
   membership / ownership); re-check role and tenancy server-side even when the UI hides the
   affordance (`view-guard.ts` is UX only).
6. **Audit logging.** Security-relevant operations write an `AuditLog` row via `audit()`
   (never throws). Audit metadata carries identifiers and refs — never credentials, codes or
   file bytes.
7. **Money in integer minor units.** Every money field ends in `Minor` (KES cents). No
   floats.
8. **Stable error codes.** `{ error: CODE, message }` with greppable codes; never leak stack
   traces or internals.
9. **Rate-limit public writes.** Apply `rateLimit(key, n, ms)` on sensitive routes (auth,
   uploads, payments, OTP verification).
10. **Payment states only through designated paths.** Never set paid/verified/active states
    outside the activation helpers (provider callback or audited FINANCE reconciliation).
11. **Demo safety.** Any feature touching user/org data must decide how the demo sandbox
    applies (`assertDemoResourceGuard`, `demoStaffMutationGuard`, `assertNotDemoActor`,
    `assertNotDemoStaffRead`) and add cases to `verification/security-tests.ts`.
12. **Lint after every change; `bun run verify` before every commit.**

---

## 6. Migration workflow

The migration history is the source of truth (5 versioned migrations +
`migration_lock.toml`):

```bash
# 1. Edit prisma/schema.prisma, then author the migration:
bun run db:generate && bun run db:migrate      # prisma migrate dev (backs up nothing —
                                               # run db:backup first on data you care about)
# 2. Grep for any status-string literals you introduced (SQLite has no enum guard):
rg "YOUR_NEW_STATUS" src/
# 3. Production applies migrations with:
bun run db:deploy && bun run db:status          # must report "up to date"
```

Rules (from [CARMAZE_DATABASE_AND_BACKUP_GUIDE.md](CARMAZE_DATABASE_AND_BACKUP_GUIDE.md)):

- **Additive-only changes** were used throughout remediation: no column dropped or retyped;
  this keeps old builds compatible with new schemas and makes rollback = previous release +
  restart.
- `db:push` survives only as a dev-only convenience and must never run against a real
  database; a fresh environment reproduces the database with `bunx prisma migrate deploy`.
- `prisma migrate status` must say "Database schema is up to date" before any deploy.
- Schema conventions: `Minor` money fields, string states with documented value sets,
  JSON-as-String columns parsed by `parseJson`, `*Event` timeline tables for state machines.
- Backups: `bun run db:backup` before every deploy or migration; daily cron on the host;
  restore drill via `scripts/db-restore-test.sh`.

---

## 7. Demo seed — production guard (read this twice)

The demo world (`prisma/seed.ts` + `seed-supply.ts`) is a **development and demonstration
aid**: seeded users, orgs, vehicles, supply data — all flagged `isDemo` and quarantined by
server-side guards.

- `prisma/seed.ts` **refuses to run when `NODE_ENV=production`** unless
  `CARMAZE_ALLOW_DEMO_SEED=YES` is deliberately set — an escape hatch that exists only for
  demo-seeded staging hosts. A real production `.env` must **never** contain that variable.
- `POST /api/admin/demo-accounts/reset` is 403-refused in production under **every**
  credential level (verified live on a production build — even a valid FOUNDER session gets
  403 `DEMO_RESET_DISABLED_IN_PRODUCTION`).
- `POST /api/auth/demo` on a clean production database returns 403 `DEMO_DISABLED`.
- `founder:create` refuses to run against a database that contains demo data.
- No API route can create `DemoAccount` rows; `package.json` contains no `prisma.seed`
  wiring, so migrations can never auto-seed.

Consequence: **a production deployment starts from migrations + `founder:create` on an empty
database — never from a copied dev database or the seed.** See
[CARMAZE_FRESH_DATABASE_INIT.md](CARMAZE_FRESH_DATABASE_INIT.md) for the negative-test proof
and [ENVIRONMENT.md](ENVIRONMENT.md) for the `CARMAZE_ALLOW_DEMO_SEED` danger note.

---

## 8. Debugging quick reference

| Symptom | Where to look |
|---|---|
| API error | `dev.log` (`console.error('[api]', e)` prints full stacks); network tab for `{error: CODE}`; `rg "CODE" src/` |
| State-machine rejection | Find the action handler: `rg "INVALID_TRANSITION" src/app/api` |
| Data inspection | `bunx prisma studio` (GUI over SQLite) |
| Blank screen | `page.tsx` BootScreen / error boundary; `dev.log` for hydration/chunk errors |
| Session unexpectedly dead | Expected after password reset / MFA-disable (`sessionVersion` revocation) |
| "Route not found" on a known endpoint | Check for silently reverted files; the `dev` script's `ensure-critical-files` guard restores known-critical files at startup |

Further recipes (adding endpoints, views, roles, payment providers, AI features):
[17-developer-guide.md](17-developer-guide.md). Environment variables:
[ENVIRONMENT.md](ENVIRONMENT.md). Security model and reporting:
[SECURITY.md](SECURITY.md).
