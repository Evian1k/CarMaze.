# CarMaze project structure

See the [repository map](../README.md#5-repository-structure) for the top-level directories. The import prefix `@/` points to `src/`.

```
src/
├── frontend/
│   ├── views/          Screens such as garage-dashboard and marketplace
│   ├── components/     Reusable UI and feature components
│   ├── hooks/          React hooks and hash routing
│   ├── stores/         Session and cart state
│   └── lib/            HTTP client, browser storage and view helpers
├── backend/
│   ├── api.ts          Request handling and authorization helpers
│   ├── auth.ts         Sessions and roles
│   ├── db.ts           Prisma client
│   ├── providers/      Email and SMS integrations
│   └── jobs.ts         Scheduled background work
├── shared/             Formatting and partner definitions
├── app/
│   ├── page.tsx        Frontend entry point and view registry
│   ├── layout.tsx      Root layout
│   ├── globals.css     Global styles
│   └── api/            Backend routes and endpoint-specific business logic
└── instrumentation.ts  Server startup hook
```

## Trace a request

Start with the URL in the browser. The [view registry](../src/app/page.tsx) maps the part after `#/` to a React screen. Find its `apiGet` or `apiSend` call, then open the matching HTTP method in the server handler.

| Browser location | Frontend screen | Server handler |
|---|---|---|
| `#/cars` | [Marketplace](../src/frontend/views/marketplace/index.tsx) | [GET /api/vehicles](../src/app/api/vehicles/route.ts) |
| `#/signin` | [Sign in](../src/frontend/views/auth/index.tsx) | [POST /api/auth/login](../src/app/api/auth/login/route.ts) |
| `#/garages` | [Garage directory](../src/frontend/views/garages/index.tsx) | [GET /api/garages](../src/app/api/garages/route.ts) |
| `#/garage-dashboard` | [Garage dashboard](../src/frontend/views/garage-dashboard/index.tsx) | [GET and PATCH /api/bookings](../src/app/api/bookings/route.ts) |

For a booking that appears on the dashboard but cannot be started, open the bookings handler and search for `INVALID_STATE`. The `GET` handler determines which bookings appear. The `PATCH` handler checks whether the requested state change is allowed. Follow `db.booking` to the `Booking` model in the [Prisma schema](../prisma/schema.prisma).

For a smaller example, compare the [health handler](../src/app/api/health/route.ts) with its [regression tests](../verification/health.test.ts).

### Navigate in VS Code

- Press **⌘P** on macOS or **Ctrl+P** on Windows and Linux. Type `bookings/route.ts` to find the handler directly.
- Press **⌘⇧O** or **Ctrl+Shift+O** inside a file to jump to a symbol such as `PATCH`.
- Expand `package.json`, `tailwind.config.ts`, `Dockerfile` or `Caddyfile` in Explorer to see related configuration files. They still live at the repository root. The [workspace settings](../.vscode/settings.json) control this grouping.

## 3.1 API routes by module (`src/app/api/`)

| Folder | Controls |
|---|---|
| `auth/` | register, login, logout, me, profile, forgot/reset password, verify-email, verify-phone, mfa/*, demo |
| `vehicles/` | listing CRUD + submit + view counting; `home/` homepage feed |
| `enquiries/`, `offers/`, `test-drives/`, `saved-vehicles/`, `saved-searches/` | marketplace engagement |
| `dealers/`, `garages/`, `garage-services/` | public directories + garage services CRUD |
| `service-requests/`, `quotes/`, `bookings/` | garage lead → quote → booking pipeline |
| `custody/` | vehicle handover lifecycle + `collection-auth` + `collect` |
| `incidents/` | security incidents (stolen vehicles, custody damage…) |
| `documents/` | verification document queue/state machine |
| `conversations/` | unified customer⇄business messaging |
| `notifications/`, `support/`, `reports/` | notifications, tickets, content reports |
| `applications/` (+ `sweep/`) | business onboarding + SLA follow-up engine |
| `orgs/` | dealer staff mgmt, storefront payload/edits, profile, me |
| `org/` | trust programme, credit ledger, transfers, business memberships |
| `billing/` | plans, subscribe, invoices (+ mark-paid/refund), M-Pesa STK/callback, `_activate.ts` |
| `memberships/`, `account/` | customer memberships + subscriptions dashboard |
| `supply/` | supplier/garage B2B: products, branches, inventory, orders (+ action/pay), quotes, fitment, catalogue, categories, alerts, reviews, saved, payments/webhook |
| `suppliers/` | public supplier directory + supplier application |
| `orders/`, `buying-requests/` | consumer parts orders; dealer sourcing board |
| `logistics/` | delivery jobs + fleet/drivers |
| `partners/` | partner directory, apply, referral requests |
| `community/` | posts, comments, votes, reactions |
| `campaigns/` | listing promotions (create/cancel; activation via billing) |
| `loyalty/`, `roadside/`, `customizer/`, `settings/`, `media/`, `files/`, `health/`, `ai/`, `security/` | loyalty ledger, roadside, 3D configs, site settings, file serving, health, AI features, access-denied telemetry |
| `dealer/` | dashboard + copilot (rule-based insights) |
| `admin/` | overview, users, staff, listings, applications(sweep), supply console, logistics, campaigns, partners, tickets, ops, broadcast, settings, audit, revenue, fees, demo-accounts(+reset) |

## 3.2 Backend helpers and dependencies

Paths are relative to `src/backend/` unless otherwise marked.

| File | Role | Change risk |
|---|---|---|
| `db.ts` | Prisma singleton | never change |
| `auth.ts` | session create/verify, ROLE map, `getSessionUser`, `hasRole` | **critical** — all auth depends on it |
| `api.ts` | `route()` wrapper, guards, error mapping | **critical** — every endpoint depends on it |
| `request-context.ts` | AsyncLocalStorage session memo + `isActorDemo()` | **critical** |
| `demo.ts` | demo sandbox guards | touches security |
| `orgs.ts` | `getMembership`, `notifyOrgMembers`, inbox links | tenancy kernel |
| `supply.ts` | org tenancy + `roleCan` permission matrix, fees, stock ops | supply-module kernel |
| `notify.ts` | in-app notifications (+ honest EMAIL/SMS failure rows) | notification fabric |
| `audit.ts` | audit-log writer (never throws) | compliance trail |
| `mpesa.ts`, `webhook-auth.ts` | Daraja client, webhook signature verification | money path |
| `rate-limit.ts` | in-memory sliding-window limiter | abuse control |
| `ids.ts` | refCode/shareId/sixDigitCode generators | used everywhere |
| `json.ts`, `src/shared/format.ts`, and `src/frontend/lib/{utils,safe-storage,client}.ts` | parseJson; money/date/county constants; cn; guarded storage; fetch + hash router helpers | low risk |
| `storefront.ts` | public storefront payload builder | public surface |
| `src/shared/partners.ts` | partner categories/status helpers | low risk |
| `totp.ts` | MFA implementation | security-sensitive |
| `src/frontend/lib/view-guard.ts` | frontend-only view gating (explicitly NOT the security boundary) | UX only |

## 3.3 Which files control which parts of the website

| Part of the site | Primary files |
|---|---|
| Route table & view gating | `src/app/page.tsx`, `src/frontend/lib/view-guard.ts`, `src/frontend/hooks/use-hash-route.ts`, `src/frontend/lib/client.ts` |
| Header/footer/nav/mobile tabbar/command palette | `src/frontend/components/layout/app-shell.tsx`, `mobile-tabbar.tsx`, `command-palette.tsx` |
| Sign-in / registration / MFA / demo catalog | `src/frontend/views/auth/index.tsx`, `src/frontend/components/auth/demo-accounts.tsx`, `src/app/api/auth/**` |
| Marketplace search UX | `src/frontend/views/marketplace/index.tsx`, `src/frontend/components/marketplace/vehicle-card.tsx` |
| Vehicle detail & engagement dialogs | `src/frontend/views/vehicle-detail/index.tsx`, `src/frontend/components/storefront/dialogs.tsx` |
| Selling & listing assistant | `src/frontend/views/sell/index.tsx`, `src/frontend/components/seller/verification-panel.tsx`, `src/frontend/components/ai/listing-assistant.tsx` |
| Seller dashboard | `src/frontend/views/seller-dashboard/index.tsx` |
| DealerOS tabs | `src/frontend/views/dealer/index.tsx` (+ `branches/branch-manager.tsx`, `biz/memberships-manager.tsx`, `billing/promotions-section.tsx`, `components/messaging`) |
| GarageOS tabs | `src/frontend/views/garage-dashboard/index.tsx` (+ storefront handover dialog) |
| Custody / protection cockpit | `src/frontend/components/protection/vehicle-protection.tsx`, `src/app/api/custody/**` |
| Supply storefront/catalogue | `src/frontend/views/supply/index.tsx`, `src/frontend/components/supply/**` |
| Supplier portal | `src/frontend/views/supplier/index.tsx`, `src/frontend/components/supplier/**` |
| Procurement | `src/frontend/views/procurement/index.tsx`, `src/frontend/components/procurement/**` |
| Logistics | `src/frontend/views/logistics/index.tsx` |
| My Garage + Vehicle Passport | `src/frontend/views/my-garage/index.tsx`, `src/app/api/mygarage/**` |
| Account (all tabs) | `src/frontend/views/account/index.tsx`, `src/frontend/components/account/**`, `src/frontend/components/protection/**`, `src/frontend/components/loyalty/rewards-panel.tsx` |
| Admin Control Center | `src/frontend/views/admin/index.tsx` + `src/frontend/views/admin/demo-tab.tsx`, `src/frontend/components/admin/**`, `src/app/api/admin/**` |
| 3D Customizer | `src/frontend/views/customizer/index.tsx`, `src/frontend/components/customizer/*` |
| Community | `src/frontend/views/community/index.tsx`, `src/app/api/community/**` |
| Public content (about/FAQ/terms/privacy/safety) | `src/frontend/views/static/index.tsx`, `src/app/api/settings/**` |

## 3.4 How to change a feature without breaking unrelated parts

1. **Locate the vertical slice**: view → components → API folder → models. Example: "garage custody" = `views/garage-dashboard` (custody tab) + `components/protection/vehicle-protection.tsx` + `api/custody/**` + models `VehicleCustody`, `CustodyEvent`, `RoadTest`, `CollectionAuthorisation`.
2. **Change the API contract first** (zod schema + response shape), keep error codes stable (`{error: CODE}`), then update the view's TypeScript types (they mirror API payloads by hand, e.g. `components/storefront/types.ts`).
3. **Respect the kernels**: never bypass `route()`, `requireUser/requireRole`, `getMembership/requireOrgMember`; never write "paid/verified/active" states outside the designated transitions (e.g. activation only via `_activate.ts`).
4. **Schema changes**: edit `prisma/schema.prisma` → `bun run db:migrate` (versioned migration; `db:push` is DEV-ONLY and must never touch production — see docs/CARMAZE_FRESH_DATABASE_INIT.md) → if you touched enums/status strings, grep for the literal strings across `src/`.
5. **Frontend-only rules**: keep role visibility logic in `view-guard.ts` + app-shell conditions, and remember it is UX, not security; keep all money math in minor units; use `parseJson` for JSON columns; use `sonner` toasts; respect `useReducedMotion` via `components/motion`.
6. **Demo safety**: if you add a feature touching user/org data, decide how the demo sandbox applies (`assertDemoResourceGuard` / `demoStaffMutationGuard`) and add a case to `verification/security-tests.ts`.
7. **Lint after every change**: `bun run lint` (the only automated gate).
