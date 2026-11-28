# CARMAZE — Environment Configuration Reference

**Canonical environment reference.** Names only — values live in `.env` on the host, never
in git, chat or logs. The placeholder-only template is [`.env.example`](../.env.example);
the authoritative companion is
[CARMAZE_ENVIRONMENT_VARIABLES.md](CARMAZE_ENVIRONMENT_VARIABLES.md). Deployment procedures:
[CARMAZE_DEPLOYMENT_RUNBOOK.md](CARMAZE_DEPLOYMENT_RUNBOOK.md).

The application validates the critical variables at boot and reports anything missing
**honestly** — by name, never by value — in health checks and error responses.

---

## 1. Variable reference

### 1.1 Required in production

| Variable | Required in production | Purpose |
|---|---|---|
| `DATABASE_URL` | Yes | SQLite connection for Prisma (e.g. `file:/opt/carmaze/data/prod.db`). Never print or commit its value |
| `AUTH_SECRET` | **Yes — boot refuses without it** | Session signing (HS256); also derives MFA secrets and the AES-256-GCM sealing of QR handover tokens. Must be ≥ 32 characters. Generate: `openssl rand -base64 48`. Rotating it logs everyone out (sessions re-issue on next login) — safe by design |
| `NEXT_PUBLIC_SITE_URL` | Yes | Public origin for absolute links and callbacks; must match the HTTPS domain Daraja calls back to |

### 1.2 M-Pesa Daraja — STK (payments)

Required when payments are enabled. Until configured, payment endpoints fail honestly
(see §4) — nothing is simulated.

| Variable | Required | Purpose |
|---|---|---|
| `MPESA_CONSUMER_KEY` | For payments | Daraja app key |
| `MPESA_CONSUMER_SECRET` | For payments | Daraja app secret |
| `MPESA_SHORTCODE` | For payments | Paybill/shortcode |
| `MPESA_PASSKEY` | For payments | Lipa na M-Pesa online passkey |
| `MPESA_ENV` | For payments | `sandbox` or `production` |
| `MPESA_CALLBACK_URL` | For payments | `https://<domain>/api/billing/mpesa/callback` |
| `MPESA_WEBHOOK_SECRET` | **Effectively required in production** | Shared secret checked (timing-safe) in the `x-carmaze-signature` header of callbacks; **callbacks fail closed (401) in production without it** |

### 1.3 M-Pesa Daraja — B2C (supplier settlement payouts)

| Variable | Required | Purpose |
|---|---|---|
| `MPESA_INITIATOR_NAME` | For B2C payouts | API initiator username |
| `MPESA_SECURITY_CREDENTIAL` | For B2C payouts | Initiator password encrypted with the Daraja public certificate |
| `MPESA_B2C_RESULT_URL` | For B2C payouts | `https://<domain>/api/admin/settlements/payout/result` |

### 1.4 Email (SMTP)

| Variable | Required | Purpose |
|---|---|---|
| `SMTP_URL` | For outbound email | e.g. `smtps://USER:KEY@smtp.host:465` (nodemailer transport; delivery rows record honest `SENT`/`FAILED` based on provider acceptance) |
| `MAIL_FROM` | For outbound email | From address, e.g. `CARMAZE <no-reply@domain>` |

### 1.5 SMS

| Variable | Required | Purpose |
|---|---|---|
| `SMS_PROVIDER` | For outbound SMS | `africastalking` or `twilio` |
| `SMS_API_KEY` | For outbound SMS | Provider key |
| `SMS_USERNAME` | For outbound SMS | Africa's Talking username / Twilio Account SID |
| `SMS_SENDER_ID` | For outbound SMS | Approved sender ID |

### 1.6 Operations

| Variable | Required | Purpose | Default |
|---|---|---|---|
| `ENABLE_JOBS` | No | `false` disables scheduled sweeps (set on secondary workers so jobs run once per deployment) | `true` |
| `LOG_LEVEL` | No | Structured log verbosity | `info` |
| `MPESA_BASE_URL` | No | Override of the Daraja API base (default per `MPESA_ENV`) — for testing gateways only | per `MPESA_ENV` |
| `OFFSITE_BACKUP_REMOTE` | For off-site backups | rclone target (e.g. `remote:carmaze-backups`) used by `scripts/offsite-sync.mjs`; backups stay local-only until it is set on the host (see §5) | unset |
| `NODE_ENV` | Set by the start script | `production` ⇒ secure cookies, fail-closed webhooks, CSP/security headers, production guards | — |

### 1.7 Upload malware scanning (recommended in production)

| Variable | Required | Purpose |
|---|---|---|
| `CARMAZE_SCAN_CMD` | Recommended | Custom malware-scan command with a `{file}` placeholder. Exit-code contract: **0 = clean, 1 = infected, ≥ 2 = error (fail-closed)**. When unset, the app auto-uses `clamdscan`/`clamscan` if installed. With **no** scanner at all, PDF/document/evidence uploads stay quarantined until staff review — fail-closed and audited, never served while unscanned |

### 1.8 Never set in production

| Variable | Status | Purpose / danger |
|---|---|---|
| `CARMAZE_ALLOW_DEMO_SEED` | **NEVER in production** | Escape hatch that permits the destructive demo seed (`prisma/seed.ts`, `/api/admin/demo-accounts/reset`) while `NODE_ENV=production`. Exists only for deliberately demo-seeded staging hosts. A real production `.env` must not contain it. Independent guards still apply: the demo-reset endpoint refuses in production under every credential level, and `POST /api/auth/demo` is disabled on a clean production database. See [DEVELOPMENT.md](DEVELOPMENT.md) §7 |

---

## 2. Boot validation behaviour

`AUTH_SECRET` is the one variable the application enforces itself, and it enforces it hard
(`src/lib/auth.ts`):

- **Production without `AUTH_SECRET`** (or shorter than 32 characters): the server refuses
  to run security-relevant session operations. Live-verified on a production build: the
  process boots, `/api/health` stays reachable (monitoring intact), but every session
  operation fails closed — login and registration return a generic `500 INTERNAL_ERROR`
  with no internal detail to the client, and the server log names the missing variable
  (never a value). There is no insecure fallback in production.
- **Development fallback:** outside production a loud warning is logged; the fallback exists
  only so local development works without secrets. Never run production this way.
- The final production build also demonstrates the guard upstream: `next build` failed at
  page-data collection when `AUTH_SECRET` was absent — the fail-fast behaviour working as
  designed.

All other variables are **honest-by-absence**: their features report themselves as
unconfigured (health endpoint, error codes) rather than pretending to work.

---

## 3. Health-check honesty (`GET /api/health`)

The health endpoint reports real state, per provider, with names only — a missing variable
is always named, its value never shown:

| Check | Reported value | Meaning |
|---|---|---|
| `status` | `ok` / `degraded` | `ok` when the database probe (`SELECT 1`) succeeds, else `degraded` |
| `database` | `connected` / `error` | Real connectivity probe |
| `mpesa` | `configured` / `not_configured` | STK credential set present |
| `mpesa_b2c` | `configured` / `not_configured` | B2C credential set present |
| `email` | `configured` / `not_configured` | `SMTP_URL` + `MAIL_FROM` present |
| `sms` | `configured (<provider>)` / `not_configured` | SMS variables present; names the active provider when configured |
| `malware_scanner` | `configured (<cmd>)` / `not_configured` | ClamAV detected or `CARMAZE_SCAN_CMD` set |
| `ai` | `managed_sdk` | Server-side managed SDK feature |

On an unconfigured deployment the honest expectation is exactly what the readiness audits
observed live: `mpesa`, `email`, `sms` and `malware_scanner` reporting `not_configured`
while the database is `connected`. Wire `/api/health` into uptime monitoring per the
[runbook](CARMAZE_DEPLOYMENT_RUNBOOK.md).

---

## 4. Honest failure modes when a variable is absent

Unconfigured does not mean silent: every dependent surface fails with a stable, truthful
signal (never a simulated success):

| Missing configuration | Behaviour |
|---|---|
| Daraja STK (billing) | `501 MPESA_NOT_CONFIGURED` naming the missing variables; a `PaymentAttempt` row is recorded `FAILED` |
| Daraja (supply-order pay) | `503 MPESA_NOT_CONFIGURED`; finance falls back to the audited manual-reconciliation path |
| `MPESA_WEBHOOK_SECRET` | Unsigned callback in production → `401 Rejected`, fail-closed, no reason revealed |
| SMTP / SMS | Verification endpoints return `503 CHANNEL_NOT_CONFIGURED` (codes never leak in responses); notification delivery rows are recorded honestly (`SENT` only on provider acceptance) |
| Malware scanner | PDF/document uploads quarantine (`423 SCAN_PENDING`); the hourly sweep releases them only after a real CLEAN verdict or staff approval |
| `OFFSITE_BACKUP_REMOTE` | `scripts/offsite-sync.mjs` exits 1 with the founder instruction — see §5 |

---

## 5. Off-site backups — `OFFSITE_BACKUP_REMOTE` + `scripts/offsite-sync.mjs`

Local backups (`bun run db:backup` → timestamped gzip, 30-copy retention) are only half the
requirement; the off-site sync script is deliberately fail-closed:

1. Configure any rclone remote once, interactively: `rclone config` (S3, B2, rsync.net — any
   remote works).
2. Set `OFFSITE_BACKUP_REMOTE="remote:carmaze-backups"` in the host `.env`. The script reads
   it from the project `.env` when cron does not inherit service environment.
3. Schedule after the nightly backup cron (runbook §8):
   `bun /opt/carmaze/scripts/offsite-sync.mjs 2>>/opt/carmaze/backups/sync.log`

Exit codes: **0** synced · **1** refused (not configured / backup dir missing) · **2**
rclone failed or missing (local backups remain intact). The script only ever `rclone copy`s
— it never deletes remote files; remote retention is the provider's lifecycle rules.

**Rule (from the deployment readiness audit): off-site backup is not claimed working until
the script has exited 0 against the real target and a file has been verified there.** Until
then, backups must be described as local-only. Restore discipline:
[CARMAZE_DATABASE_AND_BACKUP_GUIDE.md](CARMAZE_DATABASE_AND_BACKUP_GUIDE.md).

---

## 6. Handling rules

1. Never commit `.env`; `.env.example` carries names only. `.gitignore` excludes `.env*`
   (except `.env.example`), databases, `data/` and `backups/` — a clean clone produces a
   clean production tree.
2. Never paste secrets into chat, tickets or logs; the structured logger redacts
   secret-shaped keys and values as defence in depth.
3. Rotating `AUTH_SECRET` logs everyone out — sessions re-issue on the next login. Do this
   immediately if a session compromise is suspected.
4. Production check: `/api/health` reports each provider configured/unconfigured — a missing
   variable is always named, its value never shown.
5. Generate secrets on the host: `AUTH_SECRET` = `openssl rand -base64 48`;
   `MPESA_WEBHOOK_SECRET` = `openssl rand -hex 32`. chmod 600 the `.env` file.

See also: [SECURITY.md](SECURITY.md) (secrets management and reporting) ·
[PRODUCTION_READINESS.md](PRODUCTION_READINESS.md) (which variables are launch blockers) ·
[CARMAZE_DARAJA_PAYMENT_SETUP.md](CARMAZE_DARAJA_PAYMENT_SETUP.md) and
[CARMAZE_EMAIL_SMS_SETUP.md](CARMAZE_EMAIL_SMS_SETUP.md) (provider setup walkthroughs).
