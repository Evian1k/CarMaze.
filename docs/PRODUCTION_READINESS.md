# CARMAZE — Production Readiness

**Canonical readiness page.** Current verdict, dimension-by-dimension status, the founder
action checklist before public launch, and the honest list of deliberately unconfigured
behaviours. This page summarises; the evidence lives in the detailed reports it links to.

Sources of record:

- [CARMAZE_PRODUCTION_READINESS_REPORT.md](CARMAZE_PRODUCTION_READINESS_REPORT.md) — final engineering remediation report
- [CARMAZE_DEPLOYMENT_READINESS_AUDIT.md](CARMAZE_DEPLOYMENT_READINESS_AUDIT.md) — final deployment readiness audit (15 Nov 2026)
- [CARMAZE_REMAINING_BLOCKERS.md](CARMAZE_REMAINING_BLOCKERS.md) — external blocker register
- [CARMAZE_FOUNDER_PRODUCTION_HANDOVER.md](CARMAZE_FOUNDER_PRODUCTION_HANDOVER.md) — founder runbook and cost estimates
- [CARMAZE_TEST_RESULTS.md](CARMAZE_TEST_RESULTS.md) — executed-test evidence
- [SECURITY.md](SECURITY.md) — security model and open findings

---

## 1. Verdict

**LIMITED PILOT READY.**

The headline verdict of
[CARMAZE_PRODUCTION_READINESS_REPORT.md](CARMAZE_PRODUCTION_READINESS_REPORT.md) §1 (9 Nov
2026, carried forward): CARMAZE is internally consistent, security-hardened,
regression-proven (automated checks, clean typecheck and lint, browser-verified journeys)
and honest about every external dependency. What separates this from PUBLIC PRODUCTION
READY is entirely external and clearly registered in
[CARMAZE_REMAINING_BLOCKERS.md](CARMAZE_REMAINING_BLOCKERS.md). The code activates those
integrations without further changes once credentials exist.

The two later audit passes state the same position in their own words, and do not contradict
it:

- **13 Nov 2026** (same report, final audit): "**CONDITIONALLY READY** — controlled
  production launch. … Nothing in the launch path requires new application features."
- **15 Nov 2026** ([CARMAZE_DEPLOYMENT_READINESS_AUDIT.md](CARMAZE_DEPLOYMENT_READINESS_AUDIT.md)):
  "**READY FOR CONTROLLED PILOT.** … No FAILED items remain." — with an explicitly honest
  BLOCKED list of external items.

Consistent conclusion across all three: **the platform is ready to operate as a controlled
pilot and is not ready for public launch until the founder actions in §3 are complete.**

Evidence base at the time of the audits: security suite **139 passed / 0 failed** on a fresh
server (the suite grew 93 → 119 → 139 across hardening passes); `bunx tsc --noEmit` exit 0;
lint clean; production build exit 0; backup/restore drill **PASSED**; live negative-testing
of production guards on a real production build (isolated throwaway database, torn down
after tests); a full 10-role browser walkthrough of seeded demo journeys.

---

## 2. Dimension-by-dimension status

Statuses follow the readiness report's vocabulary: VERIFIED WORKING / IMPLEMENTED BUT NOT
EXTERNALLY VERIFIED / PARTIALLY IMPLEMENTED / NOT IMPLEMENTED / BLOCKED BY CREDENTIALS.

| Dimension | Status | Basis |
|---|---|---|
| **Code quality** | VERIFIED WORKING | `tsc --noEmit` exit 0, lint clean, production build exit 0 (`ignoreBuildErrors: false`), 5 versioned migrations, CI workflow (lint → tsc → fresh-DB suite → build) |
| **Frontend** | VERIFIED WORKING | Browser-verified journeys across all 10 demo roles (customer → platform-admin), mobile rendering with tab bar, error boundaries and boot-screen hardening; view guards aligned with server RBAC |
| **Backend** | VERIFIED WORKING | ~150 API route handlers behind the `route()` wrapper with zod validation, uniform errors, deny-by-default guards; 13 audited workflows server-enforced; load probe 1200 requests / 20 concurrent / 0 errors |
| **Security** | VERIFIED WORKING (open LOW items tracked) | 139-check live suite, three independent adversarial reviews with 25+ confirmed fixes verified, production-build negative tests (demo-reset guard, fail-closed webhooks, upload isolation matrix); remaining open items are LOW/process-level — see [SECURITY.md](SECURITY.md) §2 |
| **Database** | VERIFIED WORKING | 107 models, additive-only migration history, restore drill PASSED (integrity ok, row counts matched), backup script with 30-copy retention |
| **External integrations** | BLOCKED BY CREDENTIALS | M-Pesa Daraja STK + B2C, SMTP email, SMS: real code paths complete and honest when unconfigured; **no real provider round-trip has ever been executed** — the pilot must be described as payment-ready, not live-verified |
| **Hosting** | RUNBOOK VERIFIED / NOT YET PROVISIONED | Runbook commands verified against the repository (scripts, env names, systemd unit, Caddy config); the actual server, TLS and cron are founder actions marked `[NOT RUN HERE]` by definition |
| **Monitoring** | PARTIALLY IMPLEMENTED | Honest `/api/health` (DB + per-provider states), structured redacting logger, audit trail; external uptime monitoring and error tracking (Sentry/GlitchTip) are founder setup items |
| **Backups** | VERIFIED MECHANISM / TARGET BLOCKED | `db:backup` verified (timestamped gzip, 30-copy retention); restore drill PASSED; off-site sync fail-closed and live-verified in both refusal paths — actual off-site storage is BLOCKED until a target is provisioned and one sync exits 0 |
| **Legal / data protection** | ENGINEERING-READY, LEGAL REVIEW REQUIRED | Self-scoped DPA export, erasure-request workflow with human review, private identity documents with access logging; ODPC registration determination, privacy notice, processor inventory, retention schedule and breach-response ownership require Kenyan counsel — see [CARMAZE_DATA_PROTECTION_COMPLIANCE.md](CARMAZE_DATA_PROTECTION_COMPLIANCE.md) |

---

## 3. Founder action checklist before public launch

Everything below needs something outside the codebase. The exact deployment order is in
[CARMAZE_DEPLOYMENT_READINESS_AUDIT.md](CARMAZE_DEPLOYMENT_READINESS_AUDIT.md) §10 and
[CARMAZE_DEPLOYMENT_RUNBOOK.md](CARMAZE_DEPLOYMENT_RUNBOOK.md); costs are estimated in
[CARMAZE_FOUNDER_PRODUCTION_HANDOVER.md](CARMAZE_FOUNDER_PRODUCTION_HANDOVER.md) §3/§6.

| # | Action | Detail | Done when |
|---|---|---|---|
| 1 | **Daraja credentials + live payment proof** | STK set (`MPESA_CONSUMER_KEY/SECRET/SHORTCODE/PASSKEY/ENV/CALLBACK_URL`), `MPESA_WEBHOOK_SECRET`, then the B2C set for payouts. Sandbox proof first (KES 1 invoice → callback → invoice PAID), then production-mode tests; run ONE real STK push to your own phone and one B2C payout to a test supplier and confirm both callbacks | A real money round-trip exists; only then may payments be described as live |
| 2 | **SMTP / SMS providers** | `SMTP_URL` + `MAIL_FROM`; `SMS_PROVIDER/API_KEY/USERNAME/SENDER_ID` | One real verification email delivered and one real OTP delivered, with honest `SENT` delivery rows |
| 3 | **Production hosting with `AUTH_SECRET`** | VPS per runbook §1 (2 vCPU / 2–4 GB, ClamAV, UFW), `/opt/carmaze/.env` chmod 600, `AUTH_SECRET` ≥ 32 chars (`openssl rand -base64 48`), `NEXT_PUBLIC_SITE_URL`, systemd unit, Caddy TLS | `/api/health` reports `status:ok` on the production build with the expected provider states |
| 4 | **Malware scanning on the host** | `apt install clamav clamav-daemon` + `freshclam` (or a `CARMAZE_SCAN_CMD` equivalent) | One PDF upload quarantines, gets a real CLEAN verdict, and releases via the sweep |
| 5 | **Backup schedule + off-site target** | Nightly `db:backup` cron + pre-deploy backups; `rclone config` + `OFFSITE_BACKUP_REMOTE`; run `db-restore-test.sh` | One off-site sync exits 0 and a file is verified at the target; restore drill PASSED |
| 6 | **Founder account + MFA** | `bun run founder:create` with `FOUNDER_CONFIRM=YES` on a clean migrations-only database; enable MFA immediately | Exactly one FOUNDER user, zero demo rows, MFA enabled |
| 7 | **Legal / data-protection review** | ODPC registration determination, privacy notice + consent copy, terms, partner agreements, retention schedule sign-off, breach-response ownership | Kenyan counsel sign-off; privacy notice published |
| 8 | **Error monitoring** | Sentry or self-hosted GlitchTip wired to the documented hook | Production errors reach the dashboard |
| 9 | **Post-deploy gate** | Runbook §11: health check, `db:status`, security suite against a **staging** server (never the production process), founder walk-through of enquiry → listing → payment → reconcile, 1-hour soak with zero `[api]` 500s | Gate passed and recorded |
| 10 | **First-30-days operations** | Daily checklist from the handover §9: health, money reconciliation (attempts ledger vs statement), delivery FAILED ratios, backup freshness; weekly restore drill and audit-log anomaly review | Operating rhythm established |

Until each item is actually true, the standing public-claims rule applies (handover §9.9):
**claim nothing unverified** — no "payments live", no "SMS delivered", no "ODPC registered".

---

## 4. Deliberately honest / unconfigured behaviours

Unconfigured external services do not fail silently or fake success. Each surfaces a stable,
truthful signal (verified live on production builds during the deployment readiness audit):

| Situation | Honest behaviour |
|---|---|
| M-Pesa not configured (billing STK) | `501 MPESA_NOT_CONFIGURED` naming the missing variables; `PaymentAttempt` row recorded `FAILED`; nothing is ever simulated |
| M-Pesa not configured (supply-order pay) | `503 MPESA_NOT_CONFIGURED`; finance uses the audited manual-reconciliation path |
| `MPESA_WEBHOOK_SECRET` unset in production | Unsigned Daraja callback → `401 Rejected`, fail-closed, no reason revealed |
| Email/SMS providers absent | Verification endpoints return `503 CHANNEL_NOT_CONFIGURED` (codes never leak in responses); notification delivery rows record honest `SENT`/`FAILED` based on provider acceptance — `SENT` only when a provider accepted |
| No malware scanner installed | PDF/document uploads quarantine (`423 SCAN_PENDING`, `SCANNER_UNAVAILABLE`); served to nobody until a real CLEAN verdict or audited staff approval; quarantined bytes unreachable via both serving paths |
| Production without `AUTH_SECRET` | Session operations fail closed with generic `500 INTERNAL_ERROR`; the log names the missing variable, never a value; `/api/health` stays reachable for monitoring |
| Demo reset attempted in production | `403 DEMO_RESET_DISABLED_IN_PRODUCTION` before authentication — no credential level bypasses it; demo sign-in on a clean production database → `403 DEMO_DISABLED` |
| Payment success without evidence | Impossible by construction: the only paths to `PAID`/`PROTECTED`/`SETTLED` are provider callbacks (signature-gated, amount-verified, idempotent) or audited FINANCE reconciliation with an external reference and demo hard-block |
| Unpaid spotlight campaign | Never displays; display requires `APPROVED` + remaining slots + payment or comp grant |
| AI provider unavailable | `503 AI_UNAVAILABLE` with rate limits and usage logging; outputs are whitelisted and never invent data |

This honesty is architectural, not cosmetic — see [ARCHITECTURE.md](ARCHITECTURE.md) §9 and
[ENVIRONMENT.md](ENVIRONMENT.md) §4.

---

## 5. What is NOT blocking (tracked, non-blocking items)

Recorded so they are not mistaken for blockers
([CARMAZE_PRODUCTION_READINESS_REPORT.md](CARMAZE_PRODUCTION_READINESS_REPORT.md) §"high
priority", [CARMAZE_REMAINING_BLOCKERS.md](CARMAZE_REMAINING_BLOCKERS.md) §3–4):

- Multi-instance rate-limiting store — needed only if horizontal scaling is chosen
  ([SCALABILITY_ROADMAP.md](SCALABILITY_ROADMAP.md)).
- Full-account erasure human runbook — request path complete; manual workflow to be
  documented by the founder's team.
- Configurable per-org enquiry SLA (currently a fixed 24-hour insight).
- POD / branch-transfer images upload as shared public media by design (call sites send no
  `kind`).
- Content CSP — resolved in the 13 Nov hardening pass (strict CSP emitted in production).

---

## 6. Detailed report index

| Report | Contents |
|---|---|
| [CARMAZE_PRODUCTION_READINESS_REPORT.md](CARMAZE_PRODUCTION_READINESS_REPORT.md) | Full remediation record: original issues, session-by-session fixes, the 25-issue final audit, independent re-review, verification battery |
| [CARMAZE_DEPLOYMENT_READINESS_AUDIT.md](CARMAZE_DEPLOYMENT_READINESS_AUDIT.md) | Runbook ↔ repository cross-check, production-build negative tests, upload isolation matrix, founder deployment order, verdict |
| [CARMAZE_REMAINING_BLOCKERS.md](CARMAZE_REMAINING_BLOCKERS.md) | The external blocker register with exact env names and owner actions |
| [CARMAZE_FOUNDER_PRODUCTION_HANDOVER.md](CARMAZE_FOUNDER_PRODUCTION_HANDOVER.md) | Founder runbook: accounts to create, credentials, setup order, cost estimates, launch sequence, first-30-days checklist |
| [CARMAZE_SECURITY_AUDIT.md](CARMAZE_SECURITY_AUDIT.md) | Security findings and their closure state |
| [CARMAZE_TEST_RESULTS.md](CARMAZE_TEST_RESULTS.md) | Executed-test evidence with the explicit honesty list of what was NOT executed |
| [CARMAZE_DATABASE_AND_BACKUP_GUIDE.md](CARMAZE_DATABASE_AND_BACKUP_GUIDE.md) | Migration strategy, backup/restore procedures, recovery objectives |
| [CARMAZE_DEPLOYMENT_RUNBOOK.md](CARMAZE_DEPLOYMENT_RUNBOOK.md) | The exact deployment commands and rollback procedure |
| [CARMAZE_DATA_PROTECTION_COMPLIANCE.md](CARMAZE_DATA_PROTECTION_COMPLIANCE.md) | Kenya DPA 2019 compliance checklist for legal review |

See also [README.md](../README.md) (platform overview and honest maturity list),
[DEVELOPMENT.md](DEVELOPMENT.md) (how to run and verify locally), and
[SCALABILITY_ROADMAP.md](SCALABILITY_ROADMAP.md) (measured capacity and growth path).
