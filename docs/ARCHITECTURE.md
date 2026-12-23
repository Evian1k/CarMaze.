# CARMAZE — Architecture

**Canonical system overview.** This page is the professional entry point into the platform's
technical architecture. It summarises how CARMAZE is built and links to the detailed,
evidence-backed documents under `docs/`. Every statement here reflects the verified state of
the repository — see [PRODUCTION_READINESS.md](PRODUCTION_READINESS.md) for the current
verdict and [SECURITY.md](SECURITY.md) for the security model.

Related deep-dive documents:

- [CARMAZE_COMPLETE_PLATFORM_DOCUMENTATION.md](CARMAZE_COMPLETE_PLATFORM_DOCUMENTATION.md) — index and executive handover
- [02-technology-stack.md](02-technology-stack.md) — technology-by-technology inventory
- [03-project-structure.md](03-project-structure.md) — full repository map
- [19-system-diagrams.md](19-system-diagrams.md) — extended Mermaid diagrams
- [14-database-documentation.md](14-database-documentation.md) — data model detail

---

## 1. Shape of the system

CARMAZE is a **single-repo, single-deployable Next.js 16 application**. There is no separate
backend service, no second database and no mock data layer.

| Layer | Implementation | Notes |
|---|---|---|
| Frontend | React 19 single-page application rendered on the `/` route | Views are switched with shareable hash routes (`#/cars`, `#/dealer?tab=billing`) parsed by `src/frontend/hooks/use-hash-route.ts`; ~27 views lazy-load via `dynamic()` with `ssr: false` |
| API | ~150 Next.js Route Handlers under `src/app/api/**/route.ts` | Every handler is wrapped by `route()` (`src/backend/api.ts`): request context, zod validation (`parseBody`), uniform error mapping, `requireUser`/`requireRole` guards |
| Data | SQLite via Prisma 6 — **107 models**, 5 versioned migrations + `migration_lock.toml` | Money is stored in integer minor units; JSON columns are strings parsed by `src/backend/json.ts`; schema changes only via `prisma migrate dev` (additive policy) |
| Files | Local disk split into public (`/api/media/*`) and private (`/api/files/*`) zones | Served by dedicated routes with permission checks and access logging — see §6 |
| Jobs | In-process scheduler started once per server process from `src/instrumentation.ts` | `src/backend/jobs.ts` — see §7 |
| Auth | Custom JWT session system (`jose` HS256), bcryptjs, self-implemented RFC 6238 TOTP | NextAuth is installed but deliberately unused — see §4 |

```mermaid
flowchart LR
    subgraph Client["Browser (mobile-first SPA)"]
        UI["React 19 views<br/>hash-routed on /"]
        Store["Zustand session + cart<br/>safe-storage helpers"]
    end
    subgraph Next["Next.js 16 server (one process)"]
        API["~150 API route handlers<br/>route() + zod validation"]
        Guards["Auth / RBAC / org isolation<br/>demo sandbox guards"]
        Jobs["Scheduled jobs runner<br/>instrumentation.ts"]
        Spot["Spotlight rotation engine<br/>src/backend/spotlight.ts"]
    end
    subgraph Data["Data layer"]
        DB[("SQLite via Prisma<br/>107 models")]
        Files["Upload store<br/>public / private / quarantine zones"]
    end
    subgraph External["External services (founder-configured)"]
        MPesa["M-Pesa Daraja<br/>STK + B2C"]
        Mail["SMTP email"]
        SMS["SMS provider"]
        AV["Malware scanner<br/>(ClamAV or CARMAZE_SCAN_CMD)"]
    end
    UI -->|fetch /api/*| API
    Store --> UI
    API --> Guards --> DB
    API --> Files
    Jobs --> DB
    Spot --> DB
    API -.->|credentials pending| MPesa
    API -.-> Mail
    API -.-> SMS
    API -.-> AV
```

---

## 2. Single-route SPA + hash routing

`src/app/page.tsx` is the only page. Its header comment states the contract plainly: the
platform renders on the `/` route and views are switched via hash routing so URLs remain
shareable while satisfying the single-visible-route deployment.

- A `VIEWS` map registers each product view (home, marketplace, vehicle-detail, sell,
  DealerOS, GarageOS, SupplierOS, Procurement, LogisticsOS, My Garage, admin, and more) and
  lazy-loads it with `ssr: false`.
- Pre-hydration paint is a branded boot screen; a top-level error boundary turns any render
  crash into a recovery UI (auto-reload once for chunk-load errors); all `localStorage`
  access goes through `src/frontend/lib/safe-storage.ts` so sandboxed iframes cannot blank the app.
- The intro animation is gated: shown once per browser, only on bare-homepage arrival, and
  never for reduced-motion or data-saver users.

Hash routing is a routing UX, not an authorization mechanism. View-level role checks live in
`src/frontend/lib/view-guard.ts` (see §5) and are explicitly **not** the security boundary — every API
re-checks role, org membership and ownership server-side.

---

## 3. API surface

- REST-style JSON over the same origin; plural resources plus action endpoints for state
  machines (`POST /api/supply/orders/[id]/action`, `PATCH /api/custody/[id]` with
  discriminated `action` unions).
- Validation: a zod schema per endpoint; invalid bodies fail with `400 VALIDATION_ERROR` and
  per-field issues.
- Errors: `{ error: CODE, message, data? }` with stable, greppable codes
  (`UNAUTHENTICATED`, `FORBIDDEN`, `INVALID_TRANSITION`, `DEMO_SANDBOXED`,
  `MPESA_NOT_CONFIGURED`, `PLAN_LIMIT_REACHED`, ...). Stack traces never reach clients.
- Two webhook routes (`/api/billing/mpesa/callback`, `/api/supply/payments/webhook`)
  intentionally bypass the standard wrapper so they can answer Daraja in its own format —
  they still verify signatures and fail closed.
- Health: `GET /api/health` reports real database connectivity plus honest per-provider
  status (`configured` / `not_configured`). See [ENVIRONMENT.md](ENVIRONMENT.md).

---

## 4. Authentication flow

Verified by the live security suite (`verification/security-tests.ts`) and documented in
detail in [CARMAZE_SECURITY_AUDIT.md](CARMAZE_SECURITY_AUDIT.md).

1. **Credentials** — passwords hashed with bcrypt (cost 10). Login responses are generic;
   account existence is never disclosed.
2. **Session issue** — an HS256 JWT signed with `AUTH_SECRET` is set as the httpOnly,
   `sameSite=lax` cookie `carmaze_session` (`secure` in production, 7-day default; demo
   sessions are clamped server-side).
3. **Session claims** — the token carries `sub` (user id) and `sv` (the user's current
   `sessionVersion`).
4. **Per-request re-read** — every request re-reads the `User` row; only `status === 'ACTIVE'`
   resolves a session, so suspension and role revocation take effect immediately, and `sv` is
   compared against the database so **password reset and MFA-disable instantly invalidate
   every previously issued session**.
5. **MFA (optional)** — self-implemented RFC 6238 TOTP (`src/backend/totp.ts`, timing-safe
   compare). Enable/verify uses a short-lived scoped challenge JWT; disable requires the
   account password (re-authentication for a sensitive action) and revokes other sessions.
6. **Verification codes** — email/phone verification, dispatch handover OTPs, custody
   collection codes and delivery drop-off codes use crypto-secure six-digit codes that are
   bcrypt-hashed at rest, expire (10 minutes for verification codes, an absolute 72-hour TTL
   for operational OTPs), are single-use, carry attempt caps and are rate-limited per user.
   Production without a delivery provider returns honest `503 CHANNEL_NOT_CONFIGURED` —
   codes are never leaked in HTTP responses.
7. **Password reset** — SHA-256-hashed, single-use, expiring tokens with a daily cleanup job.

`AUTH_SECRET` is mandatory (≥ 32 characters) in production: boot refuses without it. MFA
secrets and the AES-256-GCM sealing of QR handover tokens derive from it, so nothing
security-relevant runs without it.

```mermaid
sequenceDiagram
    participant B as Browser
    participant A as API route (route())
    participant DB as Prisma / SQLite
    B->>A: request + carmaze_session cookie
    A->>A: verify JWT signature (AUTH_SECRET)
    A->>DB: load User by sub
    A->>A: user ACTIVE? token sv == user.sessionVersion?
    alt any check fails
        A-->>B: 401 UNAUTHENTICATED (generic)
    else all checks pass
        A->>DB: org membership / role / ownership checks
        A->>DB: scoped query
        A-->>B: 200 JSON (data scoped to caller)
    end
```

---

## 5. RBAC model

Authorization is layered and deny-by-default:

| Layer | Where | Example |
|---|---|---|
| Platform role (`User.roles`, CSV) | `requireRole` in every endpoint | `SUPPORT`, `REVIEWER`, `MODERATOR`, `FINANCE`, `ADMIN`, `FOUNDER` are staff roles; `FOUNDER` is a protected target in every admin guard |
| Org membership (`OrgMember.role`) | `getMembership` / `requireOrgMember` (`src/backend/orgs.ts`) | `OWNER`, `MANAGER`, `SALES`, `FINANCE`, `STAFF`, `MECHANIC`, supply roles |
| Action matrix | `roleCan` in `src/backend/supply.ts` | Procurement actions (quote, pay, release, approve) gated per org role |
| Resource ownership | `assertParticipant`, `canManageVehicle`, ownership helpers | Offers, custody, conversations, documents |
| Demo sandbox | `src/backend/demo.ts` guards | Demo sessions cannot touch real payments, real KYC documents, real user directories or any escrow action |

**Role lists per portal** (from `src/frontend/lib/view-guard.ts`; UX-level view gating — the server
re-checks everything):

| View | Roles allowed to render |
|---|---|
| `dealer` (DealerOS) | `DEALER_OWNER`, `DEALER_STAFF` |
| `garage-dashboard` (GarageOS) | `GARAGE_OWNER`, `GARAGE_STAFF` |
| `supplier` (SupplierOS) | `SUPPLIER_OWNER`, `SUPPLIER_STAFF` |
| `procurement` | `GARAGE_OWNER`, `GARAGE_STAFF` |
| `logistics` (LogisticsOS) | `LOGISTICS_OWNER` |
| `admin` (Control Center) | `SUPPORT`, `REVIEWER`, `MODERATOR`, `FINANCE`, `ADMIN`, `FOUNDER` |
| `account`, `my-listings`, `my-garage` | any signed-in user (data itself is server-scoped) |

Roles are granted only through audited paths (application approvals, staff invitations) —
never self-service.

---

## 6. Organisation isolation and the upload pipeline

**Org isolation.** A business is an `Org` row created only by an approved application;
`requireOwnOrg` plus org-scoped queries keep every business surface tenant-safe (cross-org
probes are denied in the security suite). Suspended organisations lose write access on every
mutating route (`ORG_SUSPENDED`). A systematic `[id]`-route sweep found no IDOR paths; quote
amounts are bid-confidential and self-dealing is blocked on both customer and procurement
sides.

**Upload pipeline** (`POST /api/upload`; contract locked by the suite's upload matrix):

- Authenticated and rate-limited; four kinds: `image` (public media), `document` (private),
  `evidence` (private, participant-gated, 1-year access expiry), `spotlight` (ad media).
- **Magic-byte sniffing** decides the actual type — the declared MIME is never trusted; a
  mismatch is refused in both directions (`415`).
- Allowlist: JPG/PNG/WEBP for images; PDF additionally allowed for private kinds. Size caps
  (8 MB images, 10 MB documents, 48 MB spotlight video with a server-verified 45 s maximum).
- PDFs containing active content (`/JavaScript`, `/OpenAction`) are refused before any bytes
  are kept.
- Server-generated filenames (`<userId>.<16hex>.<ext>`) written with exclusive-create — no
  traversal, injection or overwrite.
- Every upload writes an `UploadRecord` row and a `FILE_UPLOADED` audit entry.
- **Malware scanning** hook: ClamAV is auto-detected, or `CARMAZE_SCAN_CMD` supplies a custom
  command. With no scanner configured, PDFs/documents quarantine fail-closed
  (`423 SCAN_PENDING`, served to nobody) until an hourly re-scan sweep gets a CLEAN verdict
  or staff approval.
- **Private serving** (`GET /api/files/[name]`): owner/staff only, `Cache-Control: private,
  no-store` (a cacheability defect found and fixed during verification — privacy over
  re-download cost, and every authorised staff view always reaches the access log), every
  non-owner view and every denial recorded in `FileAccessLog` / `DocumentAccessLog`.
  Quarantined bytes are unreachable via both serving paths.

---

## 7. Scheduled jobs

`src/backend/jobs.ts` starts once per server process (from `src/instrumentation.ts`) with these
sweeps:

| Cadence | Sweep | Effect |
|---|---|---|
| Every 60 s | Spotlight slot sweep | Materialises the next rotation window even with zero traffic |
| Hourly | Application SLA sweep | Reminders/escalations (12 h idempotency window) |
| Hourly | Subscription expiry | 3-day grace → `PAST_DUE` + owner notice |
| Hourly | Campaign expiry | `ACTIVE` past `endsAt` → `ENDED` |
| Hourly | Offer expiry | `PENDING` past `expiresAt` → `EXPIRED` |
| Hourly | Upload quarantine sweep | Releases files only after a real CLEAN verdict (never approves by itself) |
| Daily | Reset-token cleanup, verification-code cleanup | Expired secrets removed from storage |
| Daily | Evidence retention sweep | Expired evidence bytes deleted after grace; records removed |

Guards: `ENABLE_JOBS=false` disables everything (secondary workers); a `globalThis` flag
makes it once-per-process and hot-reload safe; every job is idempotent and audit-logged;
timers are `unref`'d so they never keep the process alive.

---

## 8. Spotlight rotation design

CARMAZE SPOTLIGHT (homepage advertising) is **server-authoritative** (`src/backend/spotlight.ts`):

- Exposure windows are materialised as `SpotlightSlot` rows (30-minute default, admin-
  configurable). Browser timers never decide what is on screen — every visitor GET resolves
  the same slot.
- Refreshing the browser cannot restart a slot (windows are fixed database records), and
  concurrent visitors cannot advance the queue: all slot creation happens in one serialized
  SQLite transaction guarded by an in-process promise, so a burst of GETs collapses into one
  decision.
- Fair rotation: candidates are ordered by least-recently-shown, then priority, then age; an
  advertiser different from the previous slot's wins whenever alternatives exist. Slots per
  campaign are finite (payment grants or audited admin grants), so no advertiser can occupy
  the queue indefinitely.
- Honest display gate: `APPROVED` + `slotsRemaining > 0` + (`PAID` or comp grant). Unpaid
  campaigns never display; the 60-second background sweep keeps the schedule materialised
  even with zero traffic.
- Impressions are deduplicated and clicks tracked as real counters; the no-eligible-ad path
  falls back to the normal homepage hero.

---

## 9. Payments integrity (architecture-level rule)

The only paths to `PAID` / `PROTECTED` / `SETTLED` money states are provider callbacks
(signature-gated, fail-closed, amount-verified, idempotent) or audited FINANCE manual
reconciliation with an external reference and a demo hard-block. Frontend responses can never
activate a paid entitlement (`src/app/api/billing/_activate.ts` is the single activation
path). Unconfigured deployments return honest `501`/`503 MPESA_NOT_CONFIGURED` and record
`FAILED` payment attempts — success is never simulated. Detail:
[CARMAZE_PAYMENT_AND_SETTLEMENT_REPORT.md](CARMAZE_PAYMENT_AND_SETTLEMENT_REPORT.md).

---

## 10. Runtime and deployment topology

- One process serves SPA + API: `bun run dev` (development) or `bun run build && bun run
  start` (standalone production server). systemd unit with `Restart=always`, memory cap and
  Caddy TLS in front — the app port stays closed to the internet and only the proxy (which
  owns `X-Forwarded-For`) may connect.
- Production emits strict CSP and security headers (`next.config.ts`); HSTS is enforced at
  the proxy.
- Backups: `scripts/backup-db.sh` (timestamped gzip, 30-copy retention), drill-verified
  restore (`scripts/db-restore-test.sh`), fail-closed off-site sync
  (`scripts/offsite-sync.mjs`) — see [CARMAZE_DATABASE_AND_BACKUP_GUIDE.md](CARMAZE_DATABASE_AND_BACKUP_GUIDE.md)
  and [SCALABILITY_ROADMAP.md](SCALABILITY_ROADMAP.md) for the single-instance limits this
  topology imposes.

Operational procedures: [CARMAZE_DEPLOYMENT_RUNBOOK.md](CARMAZE_DEPLOYMENT_RUNBOOK.md) ·
developer workflow: [DEVELOPMENT.md](DEVELOPMENT.md).
