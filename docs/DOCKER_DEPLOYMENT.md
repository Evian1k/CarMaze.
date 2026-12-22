# CARMAZE Docker deployment

This guide describes the repository's Docker infrastructure. It does not claim that Docker alone provides
horizontal scale or a production-scale capacity.

## What is included

- `Dockerfile`: multi-stage Bun/Node build, non-root runtime and ClamAV client.
- `compose.yaml`: production PostgreSQL, application, migration job, scheduled-job worker, ClamAV and Caddy.
- `compose.dev.yaml`: lightweight PostgreSQL + application development profile; ClamAV is optional.
- Persistent PostgreSQL, upload, backup, Caddy and ClamAV volumes.
- Internal backend network; PostgreSQL and Redis (not present) are not published.

Redis is intentionally omitted. The repository's rate limiter is process-local and the scheduled jobs use
application timers. Adding Redis/container replicas without application integration would be unused
infrastructure and would not make rate limiting or jobs distributed.

## Prerequisites

- Docker Desktop with WSL2 for Windows 11.
- 8 GB RAM on development computers: keep the `scanning` ClamAV profile disabled unless needed.
- A Linux server for production, with ports 80/443 reachable and DNS pointing to the host.
- A `.env` outside Git containing production secrets.

Docker Desktop resources of about 4 CPUs and 5-6 GB RAM are a practical Windows development maximum.
The PostgreSQL and application limits are defined in Compose.

## Windows PowerShell development

From the repository:

```powershell
Copy-Item .env.example .env
docker compose -f compose.dev.yaml up -d --build
docker compose -f compose.dev.yaml ps
docker compose -f compose.dev.yaml logs -f app
```

Open `http://localhost:3000`. PostgreSQL is also bound only to `127.0.0.1:5433`.

Optional resource-intensive scanning:

```powershell
docker compose -f compose.dev.yaml --profile scanning up -d
```

Set `CARMAZE_SCAN_CMD` to your deployed scan command if using a remote ClamAV daemon.

Commands:

```powershell
docker compose -f compose.dev.yaml stop
docker compose -f compose.dev.yaml start
docker compose -f compose.dev.yaml down
docker compose -f compose.dev.yaml down -v       # deletes development data; explicit/destructive
docker compose -f compose.dev.yaml build --no-cache app
docker compose -f compose.dev.yaml exec app sh
docker stats
```

Do not put real secrets in tracked files or `.env.example`.

## Environment

Start with `.env.example`, and provide at least:

- `POSTGRES_PASSWORD`
- `AUTH_SECRET`
- `NEXT_PUBLIC_SITE_URL`
- `CARMAZE_DOMAIN`
- M-Pesa variables if enabled: `MPESA_CONSUMER_KEY`, `MPESA_CONSUMER_SECRET`, `MPESA_SHORTCODE`,
  `MPESA_PASSKEY`, `MPESA_ENV`, `MPESA_CALLBACK_URL`, `MPESA_WEBHOOK_SECRET`

Docker Compose passes secrets as environment variables at runtime; they are not copied into the image.
For a host secret manager or Docker secrets, map secrets to files and update application/configuration
code rather than baking credentials into Docker layers.

## Production deployment

Create a secure `.env`, review Compose values, and run:

```bash
docker compose -f compose.yaml pull
docker compose -f compose.yaml build
docker compose -f compose.yaml up -d
docker compose -f compose.yaml ps
docker compose -f compose.yaml logs --tail=200 app
```

The migration service runs one time before application replicas. The application containers should not
own `RUN_MIGRATIONS=true` concurrently. Caddy obtains and renews certificates for `CARMAZE_DOMAIN`.
Ensure ports 80 and 443 are reachable and DNS A/AAAA records are correct.

For a bare Linux host, use a firewall allowing 22, 80 and 443 only (subject to SSH policy), disable direct
publication of PostgreSQL/ClamAV and restrict Docker socket access.

## SQLite to PostgreSQL migration

The PostgreSQL Prisma variant is `prisma/schema.postgresql.prisma`; a generated baseline migration is at
`prisma/migrations-postgresql/0_init/migration.sql`. Prisma compatibility was validated syntactically, but
this repository has not yet been approved or supplied to run a real SQLite-to-PostgreSQL data import.

Before any production import:

1. Obtain explicit approval and freeze application writes.
2. Back up SQLite and all upload storage.
3. Copy the PostgreSQL schema and migrations to an isolated database.
4. Deploy the baseline and run Prisma status.
5. Map SQLite values/types (especially booleans, DateTimes and JSON strings) with a reviewed importer.
6. Verify counts, referential integrity, authentication and payment records.
7. Repeat restore/rehearse and have a rollback plan.
8. Switch only after founder approval.

Do not use `prisma migrate reset`, drop production databases or overwrite current data. No synthetic/demo
accounts should be imported.

PostgreSQL backup and restore examples:

```bash
docker compose -f compose.yaml exec postgres pg_dump -Fc -U carmaze carmaze > carmaze.dump
docker compose -f compose.yaml exec -T postgres pg_restore --clean --if-exists --no-owner \
  -U carmaze -d carmaze < carmaze.dump
```

Restoring with `--clean` is destructive. Restore only to an isolated database or a server after
explicitly approved maintenance. Test restores quarterly and document the recovered timestamp.

The [scripts/backup-postgres.sh](../scripts/backup-postgres.sh) helper can be run in a container with
PostgreSQL client tools and mounted backup storage. Host-level schedules should encrypt and off-site copies.

## M-Pesa and HTTPS callbacks

Set `NEXT_PUBLIC_SITE_URL` and `MPESA_CALLBACK_URL` to the public HTTPS callback origin. Caddy must be
reachable at that domain. Safaricom callback IP/authentication behavior varies by Daraja environment and
product: configure callback allow-list/network controls only according to current Safaricom/hosting
documentation. Daraja STK callbacks in this application are additionally protected where `MPESA_WEBHOOK_SECRET`
is implemented; do not interpret that secret as Safaricom-issued mutual-TLS or callback authentication.

The app does not print or persist secrets in health responses.

## Upload scanning

The app can execute a local/custom scanner or `clamdscan`. Production scans against the internal ClamAV
service. ClamAV signature updates require network access and persistent signature storage. If scanning is
unavailable, document/evidence handling follows the repository's fail-closed quarantine behavior.

## Server sizing and capacity

Affordable starting point: 4 vCPU, 8 GB RAM, 80-160 GB SSD, 3 TB transfer, daily-encrypted off-site backups.
This is a reasonable small-pilot host, not a throughput guarantee. A minimal 2 vCPU/4 GB host can work for
very low traffic but may be tight with ClamAV and PostgreSQL.

No Docker stack can promise millions of users. Initial measurable gates:

- application P95/P99 latency and error rate;
- PostgreSQL connections, CPU, cache-hit ratio and slow queries;
- Caddy/app/ClamAV memory and restarts;
- upload volume and queue/backlog behavior.

At sustained resource saturation, expand PostgreSQL (managed or dedicated), add application replicas behind
load balancing, integrate Redis for a distributed limiter/cache, use a durable queue and object storage,
and add metrics/tracing. Redis should not be introduced until application code has a verified Redis adapter.

## Estimated hosting costs

Prices vary by region and provider; values are planning estimates, not quotes:

- 4 vCPU/8 GB Linux VPS: roughly USD 20-50/month.
- managed PostgreSQL: roughly USD 15-50/month at entry tier.
- object storage/CDN/backups: usage dependent, often USD 5-20/month initially.
- domain: roughly USD 10-20/year.

Prefer free/open-source Caddy/PostgreSQL/ClamAV and an affordable VPS. Use managed database/object storage
when operational burden exceeds its cost.

## Troubleshooting

```powershell
docker compose -f compose.yaml ps
docker compose -f compose.yaml logs --tail=300
docker compose -f compose.yaml exec postgres pg_isready -U carmaze
docker compose -f compose.yaml exec app node -e "fetch('http://127.0.0.1:3000/api/health').then(async r=>console.log(r.status,await r.text()))"
docker stats
```

If Caddy has certificate issues, verify DNS, public port reachability and `CARMAZE_DOMAIN`.
If migrations fail, inspect `docker compose logs migrate` and do not run destructive reset commands.
If ClamAV signatures are stale or unavailable, uploads should remain quarantined according to application policy.
