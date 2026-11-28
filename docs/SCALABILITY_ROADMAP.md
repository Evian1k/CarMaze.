# CARMAZE — Scalability Assessment & Roadmap

**Honest scalability position.** This page separates what has been **measured** from what is
**planned or theoretical**, states the single-instance limits of the current architecture
plainly, and lays out a staged growth path. It contains no capacity claims without evidence
and no user-count projections. Companion documents:
[ARCHITECTURE.md](ARCHITECTURE.md) (system design) ·
[CARMAZE_DATABASE_AND_BACKUP_GUIDE.md](CARMAZE_DATABASE_AND_BACKUP_GUIDE.md) (SQLite vs
PostgreSQL guidance) · [CARMAZE_DEPLOYMENT_RUNBOOK.md](CARMAZE_DEPLOYMENT_RUNBOOK.md)
(production topology) · [PRODUCTION_READINESS.md](PRODUCTION_READINESS.md) (verdict).

---

## 1. Current architecture — and its plain limits

CARMAZE today is a **single-instance deployment by design**, and three of its core
mechanisms are explicitly bounded to that topology:

| Component | Current implementation | Hard limit |
|---|---|---|
| Database | SQLite (single file) via Prisma — 107 models, versioned migrations | **One writer at a time.** No multi-instance writes, no replication. Fine for pilot-scale traffic; file copy is trivially backup-able |
| Rate limiting | In-process sliding-window buckets (`src/lib/rate-limit.ts`), capped (20 000 buckets) and pruned | **Per-process only.** Buckets reset on restart; a multi-instance deployment would multiply every limit by the instance count unless a shared store (Redis or the primary database) is added first. The code comment states the rule: the controlled pilot must run as a single app instance |
| Scheduled jobs | In-process scheduler, once per server process (`src/lib/jobs.ts`), `ENABLE_JOBS=false` kill-switch for secondary workers | **One job-runner instance.** Running two runners with jobs enabled would duplicate sweeps; a durable queue is the durable-scale answer |
| Serving | One Next.js process serves the SPA and ~150 API routes; production runs the lean standalone server behind a TLS proxy | Vertical scaling first; horizontal scaling requires the Stage 3 items below |
| Spotlight rotation | Serialised on a single SQLite transaction + in-process promise | Correct on one instance; a multi-writer database needs the same serialisation re-thought |

These limits are documented in code and audits rather than hidden — see
[SECURITY.md](SECURITY.md) §2 (rate-limiter finding) and
[CARMAZE_REMAINING_BLOCKERS.md](CARMAZE_REMAINING_BLOCKERS.md) §3.

---

## 2. Measured evidence vs theoretical capacity

### 2.1 What has actually been measured

The only load-test numbers published in the documentation come from the final production
readiness audit (13 Nov 2026) and are recorded in
[CARMAZE_PRODUCTION_READINESS_REPORT.md](CARMAZE_PRODUCTION_READINESS_REPORT.md) (Tests
section) and repeated in [CARMAZE_DEPLOYMENT_GUIDE.md](CARMAZE_DEPLOYMENT_GUIDE.md):

> Load test: **1200 requests, 20 concurrent, 0 errors**; second-pass RSS lower than
> first-pass (no app-tier leak). "RSS plateaued and DECLINED on repeat passes."

Interpretation, honestly bounded:

- This was a **small, read-only probe** against a production-style build. It demonstrates
  memory stability and error-free serving at modest concurrency. It does **not** establish
  a maximum requests-per-second figure or a concurrency ceiling for the platform.
- The one OOM incident ever observed (next-server RSS ~1.8 GB on a 4 GB host) was analysed
  and attributed to **Next.js dev-mode accumulation** (per-route compile caches, HMR state
  and module graphs across the whole route set during a multi-hour dev session) — a
  dev-workload property, not an application leak. The post-fix load test showing RSS
  plateauing and declining on repeat passes supports that reading.

**Re-measurement — 28 Nov 2026 audit session (dev-mode server, 2 shared cores).**
The ladder was re-run fresh during the repository professionalisation audit, with the
harness's server-PID detection corrected to sample the actual `node` server process
(previously it could latch onto the shell wrapper and report a meaningless ~3 MB RSS):

| Level | Throughput | p50 | p95 | p99 | Error rate | Server RSS |
| --- | --- | --- | --- | --- | --- | --- |
| 20 VU | 34–41 req/s | 441–472 ms | 0.81–1.34 s | 0.86–2.09 s | **0.00%** | 73 MB, flat |
| 100 VU | 38–39 req/s | 0.92–0.97 s | 5.7–5.9 s | ~6 s | **0.00%** | 73 MB, flat |
| 500–1000 VU | not measurable in this environment | | | | — | — |

Honest reading of the fresh numbers:

- Throughput saturates around **~38–41 req/s** and stays there as concurrency rises — the
  classic queueing signature (latency inflates, errors stay at zero, throughput flat).
  Even saturated, **zero requests failed**: the platform degrades by queueing, not collapse.
- Server RSS is **flat at ~73 MB** across levels — no memory growth under load.
- The 500/1000-VU levels cannot be measured on this 2-core sandbox (the load generator and
  the dev-mode server starve each other's CPU). This is an environment limit, not a
  product limit; the ladder is designed to produce the full table against the production
  build on the deployment host.
- Dev-mode rendering is substantially slower than a production build; none of these numbers
  are production capacity figures. They establish: correctness under load (0% errors),
  memory stability, and the shape of degradation.

### 2.2 The load-test harness

`verification/load-test.mjs` exists and is repeatable
([DEVELOPMENT.md](DEVELOPMENT.md) §4):

- Ladder: **20 → 100 → 500 → 1000 concurrent virtual users**, default 20 seconds per level
  with a 3-second cooldown between levels.
- Targets four read-only public endpoints: `GET /` (homepage shell), `GET /api/vehicles`
  (database query), `GET /api/spotlight/current` (rotation), `GET /api/health`.
- Measures per level: requests/sec, median, p95, p99, error rate — plus periodic sampling
  of the server process RSS.
- The harness carries its own honesty note: results are only comparable per environment; a
  dev server (per-request compile checks) is **not** representative — capacity evidence must
  come from a run against `bun run start` (the production build).

**No full-ladder RPS/latency table has been published in the documentation.** Until such a
run is executed against a production build on the production host and recorded, the honest
statement is: the harness exists, the ladder is defined, and the single published
measurement is the 1200-request probe above. A full-ladder baseline is a Stage 1 exit
criterion (§4).

### 2.3 What is theoretical

Everything beyond that probe — user counts, sustained RPS, concurrent-writer ceilings — is
**projection, not measurement**. The staged roadmap below therefore specifies *capabilities
and re-measurement discipline*, never headline numbers.

---

## 3. The staged growth model

| Stage | Population served (order of magnitude) | One-line description |
|---|---|---|
| 1 | Controlled pilot | Current stack, single instance, runbook-exact |
| 2 | Early commercial launch | Bigger single instance, tightened operations |
| 3 | Growing national marketplace | PostgreSQL, shared limiter store, durable queue, CDN |
| 4 | Multi-region African expansion | Per-market payments + regional deployment |
| 5 | Large-scale platform | Horizontal everything, managed infrastructure, formal SLOs |

Stages are **triggered by observed load and business milestones** (each table lists its
triggers), never by calendar ambition.

---

## 4. Stage 1 — Controlled pilot (current stack)

| Dimension | Position |
|---|---|
| **Architecture** | Unchanged from this repository: one Next.js process (SPA + ~150 API routes), SQLite, in-process limiter and jobs. Single instance is a **requirement**, not a preference |
| **Infrastructure** | One VPS, 2 vCPU / 2–4 GB RAM, Ubuntu LTS, systemd (`Restart=always`, memory cap), Caddy TLS, app port closed; ClamAV installed; firewall 80/443/SSH only |
| **Database** | SQLite file; `prisma migrate deploy` only; backups via `bun run db:backup` (daily cron + pre-deploy), restore drill each week; off-site copy once `OFFSITE_BACKUP_REMOTE` exists |
| **Caching** | None beyond framework defaults and immutable caching on public media; none required at pilot scale |
| **Storage** | Local disk, public/private/quarantine zones; backups excluded from web serving |
| **Security** | As documented in [SECURITY.md](SECURITY.md); strict CSP in production; rate limits per-route; demo sandbox guards |
| **Monitoring** | `/api/health` wired to uptime monitoring; error tracking (Sentry/GlitchTip free tier); first-30-days daily checklist from the handover doc (500-free logs, money reconciliation, delivery FAILED ratios, backup freshness) |
| **Estimated resources** | Pilot run-rate ≈ **US$15–40/month** (VPS US$12–24/mo published ranges; email US$0–6/mo; SMS ~KES 1–3k/mo at pilot volume; backups US$1–5/mo; monitoring US$0) — per [CARMAZE_FOUNDER_PRODUCTION_HANDOVER.md](CARMAZE_FOUNDER_PRODUCTION_HANDOVER.md) §6, every line flagged published-price vs estimate |
| **Bottlenecks** | SQLite single writer; single process; memory cap; no horizontal headroom |
| **Risks / mitigations** | Host loss → off-site backups + restore drill (RPO ≤ 24 h, RTO minutes); dev-mode OOM confusion → always run production via `next start` with supervisor cap; unmeasured ceiling → run the full load ladder against the production build and record the baseline |
| **Trigger to advance** | Sustained growth in concurrent users, sustained write pressure (bookings/orders during peaks), or any business need for high availability |

---

## 5. Stage 2 — Early commercial launch

| Dimension | Position |
|---|---|
| **Architecture** | Still one application instance — but sized up and observed. No structural changes; all effort goes into evidence and margins |
| **Infrastructure** | Vertical step-up (e.g. 4 vCPU / 8 GB) with the same systemd/proxy topology; proxy-level connection limits and basic abuse filtering; snapshot-enabled host |
| **Database** | SQLite retained; **backup cadence tightened** (e.g. hourly during business hours) since RPO = interval since last backup; weekly restore drill becomes non-negotiable; pre-migration backups enforced in the release checklist |
| **Caching** | Introduce reverse-proxy caching for strictly public, unauthenticated GETs where safe (health, public directories); measure before adopting |
| **Storage** | Local disk with host-level snapshots added; off-site sync verified continuously |
| **Security** | Quarterly `AUTH_SECRET` rotation consideration; audit-log anomaly review weekly (the handover's `ACCESS_DENIED`/`DEMO_SANDBOXED`/`COLLECTION_CODE_FAILED` review); dependency updates |
| **Monitoring** | Add APM-style latency baselines (p95 per endpoint recorded from day 1 per the handover §9); alert on error-rate and memory-cap restarts; load-ladder re-run after each release |
| **Estimated resources** | VPS step-up (published ranges roughly US$24–48/mo at this size); monitoring/error tracking still free-tier; everything else scales with volume |
| **Bottlenecks** | The same single-writer/single-process ceiling, now approached with data; write-heavy moments (e.g. month-end settlements, campaign launches) |
| **Risks** | Confidence without evidence — the mitigation is the standing load-ladder baseline and memory trending, not assumptions |
| **Trigger to advance** | Any of the database guide's PostgreSQL triggers: multi-instance deployment desired, **sustained concurrent write pressure**, or a need for server-managed backups/replication |

---

## 6. Stage 3 — Growing national marketplace

This is the structural stage: the three single-instance mechanisms are replaced, in order,
with evidence at each step. The database migration follows the documented plan in
[CARMAZE_DATABASE_AND_BACKUP_GUIDE.md](CARMAZE_DATABASE_AND_BACKUP_GUIDE.md) §6 —
**explicitly not an in-place switch**:

| Dimension | Position |
|---|---|
| **Architecture** | Multi-instance app tier behind the proxy; jobs moved to a **durable queue** (notifications/emails/exports first, then sweeps that need cross-instance coordination); rate limiting moved to a **shared store** (Redis or the primary database) — the precondition the code comment mandates |
| **Infrastructure** | Small cluster (2+ app nodes) or managed PaaS; object storage + **CDN for media** (public images and spotlight creatives move off local disk); staging environment mirroring production for suite runs |
| **Database** | **PostgreSQL migration** per the documented plan: `prisma migrate diff` from the SQLite schema → PostgreSQL baseline → data ETL via dump/transform → dual-run verification on row counts and financial sums → cutover behind a maintenance window; the SQLite file is kept as fallback until reconciliation passes. JSON-as-String columns migrate to `jsonb` where useful |
| **Caching** | Redis (or equivalent) for the shared limiter and hot reads; CDN edge caching for public media; HTTP caching headers reviewed per endpoint class |
| **Storage** | S3-compatible object storage for uploads with the same public/private/quarantine separation; signed, access-checked serving; backups become server-managed (PITR) while the file-backup drill is retired |
| **Security** | Shared-store limiter restores per-instance correctness; webhook IP allow-listing (Daraja edge) retained; secrets move to a managed store; quarterly restore drills continue against PostgreSQL backups |
| **Monitoring** | Structured metrics (per-endpoint latency, queue depth, DB connections), alerting on SLO-ish thresholds derived from the recorded baselines; error tracking retained |
| **Estimated resources** | Multi-node VPS or PaaS (order of US$50–200/mo at small cluster scale — estimate, to be quoted), managed Postgres, Redis, object storage + CDN traffic; SMS/email scale with volume |
| **Bottlenecks** | Migration correctness (mitigated by dual-run verification); spotlight rotation serialisation needs redesign for multi-writer; queue ordering for money-adjacent jobs |
| **Risks** | Data-migration errors on financial sums (mitigation: dual-run + financial-sum reconciliation + SQLite fallback); operational complexity jump (mitigation: staged rollout, one mechanism at a time) |
| **Trigger to advance** | Sustained national growth, first cross-border demand, or availability requirements beyond a single metro |

---

## 7. Stage 4 — Multi-region African expansion

| Dimension | Position |
|---|---|
| **Architecture** | Same cluster model, deployed per region (or primary region + edge presence); region-aware routing at the proxy/CDN |
| **Infrastructure** | Regional hosting (initially one primary region + CDN edge in others); per-region staging; infrastructure-as-code so environments are reproducible |
| **Database** | Managed PostgreSQL with read replicas; regional write primary per market where data-residency rules demand it; cross-region replication strategy chosen per regulatory review |
| **Caching** | CDN as the first cache everywhere; regional Redis co-located with each write primary |
| **Storage** | Multi-region object storage with replication; per-region backup retention per local law |
| **Security** | Per-market compliance review (Kenya DPA 2019 first, then each new market's data-protection law); per-market payment-provider modules beside `mpesa.ts` following the existing provider pattern (`providerConfigured()` / fail-closed webhooks / audited activation) |
| **Monitoring** | Per-region dashboards; global error budget view; per-market delivery-success tracking (email/SMS providers differ per country) |
| **Estimated resources** | Material step-up — regional nodes, managed databases per region, CDN egress; quoted at design time, not estimated here |
| **Bottlenecks** | Cross-region consistency for money data; per-country payment integrations; verification operations (human staff) per market |
| **Risks** | Regulatory (data residency, ODPC-equivalent registrations); operational (24/7 coverage); product (county/area data is data, but payment behaviour is code — the codebase keeps Kenyan specifics concentrated in `src/lib/format.ts` and `src/lib/mpesa.ts` with a `currency` field on financial models and a reserved `?country=` parameter in admin revenue, which is the designed seam) |
| **Trigger to advance** | A second market proving sustained volume, or platform features (public APIs, third-party integrations) that outgrow the request/response model |

---

## 8. Stage 5 — Large-scale platform

| Dimension | Position |
|---|---|
| **Architecture** | Fully horizontal app tier; service extraction only where a bounded context earns it (payments, media, search); API layer for partners |
| **Infrastructure** | Multi-AZ per region, managed Kubernetes or equivalent, infrastructure-as-code, blue-green releases |
| **Database** | Managed PostgreSQL with replicas and partitioning by region/market; dedicated analytics replicas so reporting never competes with transactions |
| **Caching** | Layered: CDN → regional cache → application cache; cache invalidation designed per aggregate, not bolted on |
| **Storage** | Multi-region object storage with lifecycle tiers; media pipeline (variants, transcoding) as its own service |
| **Security** | Formal threat-modelling cadence; external penetration tests; secrets rotation automation; compliance certifications as markets demand |
| **Monitoring** | Full observability (traces, metrics, logs), SLOs with error budgets, incident-response process with on-call |
| **Estimated resources** | Quoted at design time; deliberately not estimated on this page |
| **Bottlenecks** | Organisational more than technical: verification operations, support, finance reconciliation staffing |
| **Risks** | Complexity regressions — mitigated by the standing rule that every money-path change keeps its suite coverage and audit trail |
| **Trigger** | Not applicable — this stage is entered deliberately, with a business case |

---

## 9. Re-measurement discipline (applies to every stage)

1. **Capacity claims only from recorded runs.** Every capacity statement must trace to a
   saved load-ladder output (command, host spec, build mode, date). The harness's own
   honesty note is binding: production-build targets only.
2. **Memory trending over point readings.** RSS behaviour across repeat passes (the
   plateau/decline pattern from the audit) is the leak signal — track it per release.
3. **Re-run the ladder after** each release, each infrastructure change, and each database
   migration stage; compare against the recorded baseline rather than intuition.
4. **Financial sums are the migration gate.** In any PostgreSQL move, dual-run
   reconciliation of row counts **and financial sums** passes before cutover — the database
   guide's rule, unchanged.
5. **No public capacity claims without a recorded run.** Marketing material must not cite
   numbers that do not exist in an executed, recorded test.

See also [PRODUCTION_READINESS.md](PRODUCTION_READINESS.md) for what is launch-blocked
today, and [README.md](../README.md) §12 for the short public-facing version of this
position.
