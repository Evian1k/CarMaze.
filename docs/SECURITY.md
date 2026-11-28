# CARMAZE — Security Model & Responsible Disclosure

**Canonical security summary.** This page condenses the verified security posture and
explains how to report vulnerabilities. It does not restate the full evidence: the
authoritative sources are
[CARMAZE_SECURITY_AUDIT.md](CARMAZE_SECURITY_AUDIT.md) (audit + findings),
[CARMAZE_PRODUCTION_READINESS_REPORT.md](CARMAZE_PRODUCTION_READINESS_REPORT.md)
(remediation record, per-issue fixes),
[CARMAZE_FOUNDER_PRODUCTION_HANDOVER.md](CARMAZE_FOUNDER_PRODUCTION_HANDOVER.md)
(independent re-review) and
[CARMAZE_DEPLOYMENT_READINESS_AUDIT.md](CARMAZE_DEPLOYMENT_READINESS_AUDIT.md)
(live negative-testing on a production build). This page deliberately omits implementation
details (exact secret formats, exact limiter thresholds) that would only aid attackers.

---

## 1. Security model at a glance

| Control | Design |
|---|---|
| **Authentication** | bcrypt password hashing; HS256 JWT session in an httpOnly, `sameSite=lax` cookie (`secure` in production); generic login errors that never disclose account existence |
| **Session validity** | Every request re-reads the `User` row — only `ACTIVE` users hold sessions, so suspension and role revocation are immediate; a `sessionVersion` claim is checked against the database, so password reset and MFA-disable instantly invalidate every previously issued session |
| **MFA** | Optional RFC 6238 TOTP with timing-safe verification; enabling uses a short-lived scoped challenge; disabling requires the account password (step-up re-authentication) and revokes other sessions |
| **Authorization** | Deny-by-default, layered: platform roles (`requireRole`), org membership (`requireOrgMember`), per-action role matrix for procurement, resource-ownership checks; roles granted only through audited application approvals and invitations — never self-service |
| **Organisation isolation** | Org-scoped queries on every business surface; cross-org probes are denied in the verification suite; suspended organisations lose write access on every mutating route (`ORG_SUSPENDED`); a systematic IDOR sweep of `[id]` routes found no gaps; bid confidentiality and self-dealing guards on quotes |
| **Upload safety** | Authenticated, rate-limited uploads; magic-byte content sniffing with declared-vs-actual MIME anti-spoofing (refused both directions); strict type allowlist; size caps; server-generated filenames written exclusive-create (no traversal, injection or overwrite); PDFs with active content refused before bytes are kept |
| **Private documents** | Served only to the owner or authorised staff via a dedicated route with `Cache-Control: private, no-store`; every authorised view and every denial is written to an access log; evidence files carry a 1-year access expiry; quarantined (unscanned) bytes are unreachable via both serving paths |
| **Payments** | Webhook callbacks verify a shared-secret signature with a timing-safe comparison and **fail closed in production** when the secret is unset; amounts are checked against an immutable authorization snapshot; processing is idempotent per checkout reference; paid entitlements can only be activated by provider callbacks or audited FINANCE reconciliation — never by a frontend response; demo accounts are centrally blocked from triggering real payments |
| **Rate limiting** | Sliding-window limiter keyed per user and IP on sensitive routes (authentication, uploads, payments, OTP verification); single-instance by design for the controlled pilot — see §4 |
| **Verification codes** | Crypto-secure one-time codes, hashed at rest, single-use, expiring, attempt-capped, and rate-limited per user for both requests and confirmations; production without a delivery provider returns `503 CHANNEL_NOT_CONFIGURED` — codes are never leaked in HTTP responses |
| **Audit logging** | Security-relevant operations write audit rows (never throws); log records carry identifiers and references, never credentials, codes or file bytes; the structured logger redacts secret-shaped keys and values as defence in depth |
| **Secrets management** | `AUTH_SECRET` (≥ 32 chars) is mandatory in production — boot fails without it; MFA secrets and QR-token sealing derive from it; `.gitignore` excludes env files, databases, upload and backup directories; a credential-pattern sweep across tracked files runs before release |
| **Transport & headers** | Strict CSP, `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy` and HSTS are emitted in production (`next.config.ts`); HSTS is additionally enforced at the TLS-terminating proxy; the app port is never internet-facing — only the reverse proxy connects |

---

## 2. Current known findings (severity-classified)

The security audit's HIGH and MEDIUM findings were all closed across the remediation passes
(each fix verified by the extended live suite — 93 → 119 → 139 checks, most recently
**139 passed / 0 failed** at the 15 Nov 2026 deployment readiness audit). The items below
are the findings that remain **open or accepted** today, with honest classification:

| Severity | Finding | State | Note |
|---|---|---|---|
| LOW (accepted) | Rate limiting is in-process (single instance); buckets reset on restart | DOCUMENTED, acceptable for the mandated single-instance pilot | A restart also ends the sessions an attacker was hammering. A shared store (e.g. Redis) is required **before any horizontal scaling** — otherwise every limit is multiplied by the instance count |
| LOW (open) | Upload malware scanning is not connected on any host yet | OPEN — hook ready, credential/host-gated | The strict magic-byte allowlist is the active defence; documents quarantine fail-closed until a scanner exists. Install ClamAV (or set `CARMAZE_SCAN_CMD`) before high-volume public launch |
| LOW (open) | Step-up re-authentication is implemented for MFA-disable only; other sensitive actions rely on role checks | OPEN — hardening backlog | Acceptable for pilot; tracked in the audit's residual notes |
| LOW (open, by design) | `GET /api/media/*` is an intentionally public pool (marketplace/storefront images) | DOCUMENTED | Attachment visibility inside authorised conversations is a known, accepted trade-off; private documents and evidence use the separate gated route |
| PROCESS (open) | Full-account erasure is a human workflow, not automatic | OPEN — founder ops | The request path is complete and honest (erasure requests land as DPO tickets with staff notification); financial/fraud/dispute records have lawful retention by design. The founder team must document the manual runbook |
| LEGAL (open) | Kenya DPA 2019 items: ODPC registration determination, privacy notice, processor inventory, retention schedule sign-off, breach-response ownership | OPEN — legal review, not code | Engineering-side data-protection features (self-scoped export, erasure workflow, private identity documents with access logs, honest delivery records) are implemented; see [CARMAZE_DATA_PROTECTION_COMPLIANCE.md](CARMAZE_DATA_PROTECTION_COMPLIANCE.md) |

Recently closed (for clarity, since older documents list them as open): the strict CSP and
security headers flagged "pre-launch" in the original audit are now emitted in production
(13 Nov 2026 hardening pass), and the session-survives-password-reset,
plaintext-code-storage and missing-upload-endpoint findings were closed earlier with
suite-verified fixes. External launch blockers (payment proof, email/SMS providers,
off-site backup target, hosting) are tracked in
[PRODUCTION_READINESS.md](PRODUCTION_READINESS.md), not here.

---

## 3. Verification discipline

Security claims in CARMAZE are tied to executed checks, not intentions:

- **Live security suite** (`bun verification/security-tests.ts`; see
  [DEVELOPMENT.md](DEVELOPMENT.md) §4): demo-vs-real isolation, RBAC denials, cross-tenant
  isolation, upload matrix, verification-code lifecycle, session revocation, privacy,
  payment guards, OTP brute-force limits. Latest published run: **139 passed / 0 failed**
  ([CARMAZE_DEPLOYMENT_READINESS_AUDIT.md](CARMAZE_DEPLOYMENT_READINESS_AUDIT.md)).
- **Production-build negative testing** (same audit): demo-reset guard refuses under every
  credential level, demo sign-in disabled on clean production databases, fail-safe startup
  without `AUTH_SECRET`, unsigned callback rejected 401, full upload-isolation matrix,
  founder bootstrap refusing duplicates, backup/restore drill passed, off-site sync
  fail-closed.
- **Independent re-review**: a founder-directed pass re-verified the 25 audit fixes and
  found further bypasses, all fixed and suite-verified
  ([CARMAZE_FOUNDER_PRODUCTION_HANDOVER.md](CARMAZE_FOUNDER_PRODUCTION_HANDOVER.md)).
- **CI**: lint → `tsc --noEmit` → fresh ephemeral database → live security suite →
  production build on every push (`.github/workflows/ci.yml`).

---

## 4. Deployment-topology prerequisites the security model assumes

The controls above assume the documented topology; they weaken if it is violated:

1. **Single app instance.** The in-process rate limiter and in-process scheduled jobs are
   correct only for one process. Run the controlled pilot as a single instance (systemd
   `Restart=always`); set `ENABLE_JOBS=false` on any secondary worker; do not scale
   horizontally before moving to a shared limiter store
   ([SCALABILITY_ROADMAP.md](SCALABILITY_ROADMAP.md)).
2. **Proxy in front, app port closed.** Only the TLS-terminating proxy may reach the app; it
   owns `X-Forwarded-For` (the limiter trusts the last trusted hop), terminates HSTS and
   must not log query strings (tokens/OTPs never reach access logs).
3. **Secrets on the host only.** `.env` chmod 600, never committed, values never pasted into
   tickets or chat ([ENVIRONMENT.md](ENVIRONMENT.md)).
4. **Fail-closed posture kept intact.** Do not bypass `_activate.ts`, webhook signature
   checks, or the quarantine workflow when extending the platform; new money paths must
   follow the provider-callback-or-audited-reconciliation rule
   ([ARCHITECTURE.md](ARCHITECTURE.md) §9, [DEVELOPMENT.md](DEVELOPMENT.md) §5).

---

## 5. Responsible disclosure

CARMAZE runs a coordinated, private disclosure process. **Report vulnerabilities privately
via GitHub to the repository owner — do not open public issues for security problems.**

How to report:

1. Go to the CARMAZE GitHub repository and contact the repository owner directly through
   GitHub (owner profile / private message), or open a GitHub **security advisory** where
   the repository's security feature is available. General contact channels are published
   on the platform's About page.
2. Include: a clear description of the issue, the affected URLs/endpoints, step-by-step
   reproduction, observed vs expected behaviour, and your assessment of impact. Proof-of-
   concept material should be limited to the minimum needed to demonstrate the issue.
3. Please do **not**: use automated scanners at volume, attempt denial-of-service, access
   or exfiltrate real user data, demand payment, or disclose the issue publicly before a fix
   is available. Any account you create for testing should use clearly test-identifiable
   data.

What we commit to in return:

- Reports are reviewed by the maintainer and acknowledged privately; you will receive the
  outcome of the assessment and, where a fix is made, credit at your discretion.
- Findings are triaged against the standing findings register (§2); confirmed issues enter
  the remediation workflow — minimal server-side fix, suite-verified regression check, and
  an honest record in the audit documentation.
- There is no bug-bounty programme; reports are voluntary. Nothing in this policy grants
  permission to test systems you do not have an account with beyond what the public surface
  allows.

Non-security issues (bugs, feature requests) belong in normal public repository issues.

---

## 6. Related documents

- [CARMAZE_SECURITY_AUDIT.md](CARMAZE_SECURITY_AUDIT.md) — full audit and per-finding record
- [CARMAZE_PRODUCTION_READINESS_REPORT.md](CARMAZE_PRODUCTION_READINESS_REPORT.md) — 25-issue fix record + independent re-review
- [CARMAZE_DATA_PROTECTION_COMPLIANCE.md](CARMAZE_DATA_PROTECTION_COMPLIANCE.md) — Kenya DPA 2019 compliance checklist
- [CARMAZE_ENVIRONMENT_VARIABLES.md](CARMAZE_ENVIRONMENT_VARIABLES.md) / [ENVIRONMENT.md](ENVIRONMENT.md) — secrets handling rules
- [PRODUCTION_READINESS.md](PRODUCTION_READINESS.md) — current verdict and launch blockers
