# CARMAZE

**New to the codebase?** [Trace a screen to its API](docs/03-project-structure.md#trace-a-request) · [Run local checks](docs/17-developer-guide.md#local-development) · [Browse the database models](prisma/schema.prisma)

**FastAPI pilot** — [Run the read-only Python API alongside Next.js](backend/README.md). The existing frontend still uses Next.js routes.

## Docker deployment

Production and development Docker instructions are in [docs/DOCKER_DEPLOYMENT.md](docs/DOCKER_DEPLOYMENT.md).
The production stack provides CARMAZE, PostgreSQL, ClamAV, a scheduled-job worker and Caddy.
Redis is not included: no Redis-backed cache, distributed rate limiter or durable job queue currently exists in this repository.
Docker/PostgreSQL support is not an automatic SQLite data import; existing SQLite data requires an approved, tested and reviewed migration.

**FIND. CONNECT. DRIVE.**

CARMAZE is a premium automotive technology platform connecting vehicle buyers, sellers, dealerships, garages, parts suppliers and automotive service providers in one connected ecosystem — marketplace, business operating systems, advertising and ownership tools under a single brand.

> **Status: controlled-pilot candidate.** The application code is feature-complete for pilot operation and verified by an automated security/regression suite; live external integrations (M-Pesa Daraja credentials, SMTP/SMS providers, production hosting) still require founder configuration. See [Deployment](#deployment) and [docs/CARMAZE_PRODUCTION_READINESS_REPORT.md](docs/CARMAZE_PRODUCTION_READINESS_REPORT.md).

---

## 1. Platform overview

| Layer | What it does |
| --- | --- |
| **Marketplace** | Search, filters, AI-assisted car finder, vehicle detail pages, comparisons, favourites, enquiries, offers and viewing appointments across private sellers and verified showrooms. |
| **Showroom / DealerOS** | Dealer onboarding, verification, inventory management, staff, branches, leads, promotions, public storefronts, subscriptions and spotlight advertising. |
| **GarageOS** | Garage applications and verification, services and packages, booking, quotes, job cards, vehicle custody with handover evidence and collection codes, receipts and dispute handling. |
| **SupplierOS** | Supplier onboarding and verification, parts catalogue with vehicle fitment, stock and warehouse management, purchase orders and garage procurement. |
| **LogisticsOS** | Delivery partner onboarding, delivery jobs, assignment, pickup/delivery milestones and proof-of-delivery workflows. |
| **My Garage (customer)** | Personal vehicle records, service history, maintenance reminders, bookings, parts orders and notifications. |
| **CARMAZE SPOTLIGHT** | Homepage advertising platform: campaign creation, admin approval, server-controlled 30-minute exposure slots, fair visitor rotation and impression/click analytics. |
| **Community & messaging** | Community posts with comments and reactions, private enquiry messaging, notifications and support tickets. |
| **Super Admin Control Center** | Role-isolated administration: users, organisations, verification, listings, bookings, custody, orders, logistics, spotlight, subscriptions, payments, settlements, disputes, support, audit logs and platform settings. |

---

## 2. Feature maturity

Statuses reflect what is **verified in this repository** — not aspirational.

**Implemented and verified**

- Customer marketplace (search, filters, favourites, enquiries, offers, test-drive/viewing requests)
- Authentication: registration, login, email/phone verification with expiring single-use codes, password reset, optional TOTP multi-factor authentication, session revocation on credential change
- Role-based access control with server-side route guards per business system and strict organisation data isolation
- Dealer / garage / supplier / logistics onboarding with document-based business verification
- Public storefronts for verified businesses
- Garage job cards, vehicle custody (odometer/fuel records, handover evidence, collection codes) and receipts
- Supplier catalogue, fitment finder, stock/warehouses and purchase orders
- Logistics delivery jobs with event history
- CARMAZE SPOTLIGHT: campaign lifecycle (draft → approval → scheduled → live → ended), server-authoritative 30-minute slots, fair rotation, impression/click tracking, advertiser analytics, admin management
- Subscriptions with plan entitlements enforced server-side, invoicing, grace periods and expiry handling
- M-Pesa STK push, callback verification, idempotency and reconciliation code paths (activate with credentials)
- Supplier settlement ledger with B2C payout and manual reconciliation
- Secure upload pipeline: authentication, magic-byte content sniffing, size caps, server-generated filenames, private-document quarantine with staff approval and full access logging
- Scheduled jobs: application SLA sweeps, subscription expiry, campaign expiry, token/code cleanup
- Privacy: data-subject export (Kenya DPA) and erasure-request workflow
- Audit logging across security-relevant operations
- AI assistants (car finder, listing assistant, garage assistant) with strict whitelisted outputs, rate limits and usage logging — outputs never invent data

**Partially implemented (code present, external dependency required)**

- Live email/SMS delivery (real SMTP/Africa's-Talking/Twilio code paths; requires provider credentials)
- M-Pesa payments and B2C payouts (complete code paths; require Daraja credentials and payment-provider evidence)
- Upload malware scanning (scanner hook auto-uses ClamAV when installed; otherwise documents stay quarantined fail-closed)

**Planned / not implemented**

- Payments beyond M-Pesa (cards, banks)
- Multi-region deployment
- Native mobile applications

---

## 3. Architecture

CARMAZE is a Next.js 16 single-route application: the product renders on `/` with views switched via shareable hash routes, backed by ~150 API routes and a Prisma-managed database (107 models). Authentication uses signed JWT session cookies with database-verified session versions. All privileged decisions (entitlements, moderation, custody, payouts, spotlight scheduling) are enforced server-side.

```mermaid
flowchart LR
    subgraph Client["Browser (mobile-first SPA)"]
        UI["React 19 views<br/>hash-routed on /"]
    end
    subgraph Next["Next.js 16 server"]
        API["API route handlers<br/>zod-validated"]
        Guards["Auth + RBAC +<br/>org isolation"]
        Jobs["Scheduled jobs runner<br/>(instrumentation)"]
    end
    subgraph Data["Data layer"]
        DB[("SQLite via<br/>Prisma ORM")]
        Files["Upload store<br/>(public / private zones)"]
    end
    subgraph External["External services (founder-configured)"]
        MPesa["M-Pesa Daraja<br/>STK + B2C"]
        Mail["SMTP email"]
        SMS["SMS provider"]
        AV["Malware scanner<br/>(optional ClamAV)"]
    end
    UI -->|fetch /api/*| API
    API --> Guards --> DB
    API --> Files
    Jobs --> DB
    API -.->|credentials pending| MPesa
    API -.-> Mail
    API -.-> SMS
    API -.-> AV
```

Deeper documentation lives in [`docs/`](docs):

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — component map and data flow
- [`docs/19-system-diagrams.md`](docs/19-system-diagrams.md) — full system diagrams
- [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md) — developer workflow
- [`docs/ENVIRONMENT.md`](docs/ENVIRONMENT.md) — environment variables
- [`docs/SECURITY.md`](docs/SECURITY.md) — security model and reporting
- [`docs/SCALABILITY_ROADMAP.md`](docs/SCALABILITY_ROADMAP.md) — scaling path and measured capacity
- [`docs/PRODUCTION_READINESS.md`](docs/PRODUCTION_READINESS.md) — readiness verdict and blockers
- [`docs/CARMAZE_DEPLOYMENT_RUNBOOK.md`](docs/CARMAZE_DEPLOYMENT_RUNBOOK.md) — operations runbook

---

## 4. Technology stack

Only technologies present in this repository are listed.

| Area | Technology |
| --- | --- |
| Framework | Next.js 16 (App Router), React 19, TypeScript 5 |
| Styling | Tailwind CSS 4, shadcn/ui (New York), Lucide icons, framer-motion |
| State | Zustand (client), TanStack Query (server state) |
| Database | SQLite via Prisma ORM (107 models, versioned migrations) |
| Auth | JWT session cookies (`jose`), bcryptjs password hashing, TOTP MFA |
| 3D | three.js, @react-three/fiber, @react-three/drei (vehicle customizer) |
| Email/SMS | nodemailer, Africa's Talking / Twilio providers |
| Validation | zod on every API boundary |
| Charts | recharts |
| AI | `z-ai-web-dev-sdk` (server-side only; three whitelisted assistant features) |
| Runtime | Bun |

---

## 5. Repository structure

```
├── backend/                 # Local FastAPI pilot (Python)
├── src/
│   ├── frontend/            # React views, components, hooks, stores and browser helpers
│   ├── backend/             # Authentication, database access, payments and jobs
│   ├── shared/              # Formatting and partner definitions used on both sides
│   ├── app/                 # Next.js entry points
│   │   ├── page.tsx         # Frontend view registry
│   │   └── api/             # Backend HTTP handlers and endpoint-specific logic
│   └── instrumentation.ts   # Starts scheduled jobs on the server
├── prisma/
│   ├── schema.prisma        # 107-model data model
│   ├── migrations/          # Versioned SQL migrations
│   └── seed.ts              # Demo-world seed (guarded; never runs in production)
├── scripts/                 # Founder/admin utilities (create-founder, backup, brand)
├── verification/            # Automated suites: security, spotlight, e2e, roles, load
├── docs/                    # Product, operations and audit documentation
└── public/                  # Brand assets, icons, intro video, manifest
```

### Where the backend starts

Next.js runs both sides in one application. Follow a garage booking request through these files.

1. The [garage dashboard](src/frontend/views/garage-dashboard/index.tsx) calls `GET /api/bookings` to list bookings and `PATCH /api/bookings` to update one.
2. The [bookings handler](src/app/api/bookings/route.ts) is the server entry point. It validates requests and enforces permissions.
3. The handler uses [authentication](src/backend/auth.ts) and the [Prisma client](src/backend/db.ts) to work with the [database models](prisma/schema.prisma).

Keep browser code in `src/frontend`. Call the API over HTTP. Keep database access, credentials and authorization in server code. Put only browser-safe code used on both sides in `src/shared`.

See the [feature directory](docs/03-project-structure.md) for more examples.

---

## 6. Requirements

Verified development prerequisites:

- **Bun** ≥ 1.3 (runtime and package manager)
- **Node.js** ≥ 20 (compatible runtime for Next.js)
- ~2 GB free disk for dependencies, database and build output

---

## 7. Local installation

```bash
# 1. Clone
git clone https://github.com/Evian1k/CarMaze.git
cd CarMaze

# 2. Install dependencies (frozen lockfile)
bun install --frozen-lockfile

# 3. Configure environment
cp .env.example .env
# Edit .env — at minimum set AUTH_SECRET (openssl rand -base64 48).
# The app refuses to boot in production without it and warns in development.

# 4. Initialise the database
bunx prisma generate
bunx prisma migrate deploy     # apply versioned migrations
bun prisma/seed.ts             # OPTIONAL: demo world (dev only — see guard note below)

# 5. Create the first founder/admin account safely
bun run founder:create         # interactive; writes an audit log entry

# 6. Run the development server
bun run dev                    # http://localhost:3000
```

> The demo seed is a development aid. It is hard-guarded: it cannot execute while
> `NODE_ENV=production` unless `CARMAZE_ALLOW_DEMO_SEED=YES` is deliberately set
> (documented escape hatch for demo-staging hosts). A real production `.env` must
> not contain that variable.

---

## 8. Environment configuration

A complete, placeholder-only template is provided in [`.env.example`](.env.example). Every variable is documented inline. Summary:

| Variable | Required | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | Yes | SQLite connection |
| `AUTH_SECRET` | Yes (production) | Session signing; boot fails without it in production |
| `NEXT_PUBLIC_SITE_URL` | Yes (production) | Public origin; must match Daraja callback domain |
| `MPESA_*` | For payments | Daraja STK + B2C credentials and callback URLs |
| `SMTP_URL`, `MAIL_FROM` | For email | Outbound email transport |
| `SMS_*` | For SMS | Africa's Talking or Twilio |
| `ENABLE_JOBS` | No | Set `false` on secondary workers to avoid duplicate scheduled jobs |
| `OFFSITE_BACKUP_REMOTE` | No | rclone target for off-site database backups |
| `CARMAZE_SCAN_CMD` | No | Custom upload malware-scanner command |

Never commit real credentials. `.gitignore` excludes `.env`, databases and upload directories.

---

## 9. Testing

All suites run against a running development server and use no mock data.

```bash
# Type check + lint + security suite (93 checks: auth, uploads, isolation, payments guards…)
bun run verify

# Spotlight advertising suite (campaign lifecycle, rotation, analytics, admin control)
bun verification/spotlight-tests.ts

# Role-based journey coverage (customer, dealer, garage, supplier, logistics, admin)
bash verification/role-coverage-v2.sh

# End-to-end workflow suite (register → marketplace → business portals)
bun verification/workflow-e2e.ts

# Read-only load test (20→1000 concurrent users against public endpoints)
bun verification/load-test.mjs

# Backup / restore drill (isolated copy; production data untouched)
bash scripts/db-restore-test.sh

# Production build
bun run build && bun run start
```

Never claim a check passed without running it; suite output states exact counts and exit codes.

---

## 10. Deployment

The verified deployment process is documented in [`docs/CARMAZE_DEPLOYMENT_RUNBOOK.md`](docs/CARMAZE_DEPLOYMENT_RUNBOOK.md) (provisioning, environment, migrations, first founder account, health checks, backup schedule, rollback). [`docs/CARMAZE_DEPLOYMENT_GUIDE.md`](docs/CARMAZE_DEPLOYMENT_GUIDE.md) covers hosting options.

**Honest separation:** the application code is deployment-ready; the following remain founder actions before public launch — Daraja credentials with live payment proof, an SMTP/SMS provider, production hosting with `AUTH_SECRET` set, and legal review of the data-protection items in [`docs/CARMAZE_DATA_PROTECTION_COMPLIANCE.md`](docs/CARMAZE_DATA_PROTECTION_COMPLIANCE.md).

---

## 11. Security

- **Authentication** — bcrypt password hashing, expiring single-use verification codes with attempt caps, TOTP MFA, session-version revocation (password reset kills every existing session instantly).
- **Authorization** — server-side RBAC on every API route; organisation-scoped queries; staff roles strictly isolated from business-owner roles; admin control center reachable only by staff roles.
- **Document protection** — private uploads served only to authorised viewers via an access-logged route with `no-store` caching.
- **Upload safety** — magic-byte MIME sniffing with anti-spoofing, size caps, server-generated filenames, quarantine of unscannable documents.
- **Payments** — callback signature verification (fail-closed), idempotent processing, reconciliation endpoints; never activated without credentials.
- **Secrets** — validated at boot; never committed; `.gitignore` blocks env files, databases and uploads.

Responsible disclosure: security issues should be reported privately to the repository owner via GitHub rather than opened as public issues. See [`docs/SECURITY.md`](docs/SECURITY.md).

---

## 12. Scalability

**Current honest position:** CARMAZE runs on SQLite with an in-process rate limiter and in-process scheduled jobs. A measured read-only load test (20→1000 concurrent users) and the full analysis are documented in [`docs/SCALABILITY_ROADMAP.md`](docs/SCALABILITY_ROADMAP.md). The architecture serves a controlled pilot and early commercial launch well; scaling to millions of concurrent users requires the staged PostgreSQL + cache + queue + multi-instance roadmap described there. No unsupported capacity claims are made.

---

## 13. Contributing

1. Open or comment on an issue describing the change before large work.
2. Branch from `main`; keep changes focused.
3. Run `bun run verify` before every commit — CI-equivalent local gate.
4. Add or extend verification suites for behaviour changes (`verification/`).
5. Commit with clear, descriptive messages; never force-push shared branches; never commit secrets, databases or uploads.

---

## 14. Licensing

**No licence has been attached to this repository yet.** CARMAZE is a proprietary commercial product by default under applicable copyright law. The choice of licence (proprietary EULA, source-available, or an open-source licence) is an explicit founder decision and must not be assumed by contributors. Until a `LICENSE` file is published, all rights are reserved by the repository owner.

---

## 15. Company identity

CARMAZE — Find. Connect. Drive.

Kenya's connected automotive ecosystem: buy, sell, customise and care for vehicles, all in one place.

Operated from Nairobi, Kenya. Contact channels are published on the platform's About page. Legal entity registration details are maintained privately by the founder.
