# syntax=docker/dockerfile:1

FROM oven/bun:1 AS dependencies
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

FROM dependencies AS development
WORKDIR /app
COPY . .
RUN DATABASE_URL="postgresql://build:build@127.0.0.1:5432/build" bunx prisma generate --schema prisma/schema.postgresql.prisma
EXPOSE 3000
CMD ["bun", "run", "dev"]

FROM oven/bun:1 AS builder
WORKDIR /app
COPY --from=dependencies /app/node_modules ./node_modules
COPY package.json bun.lock next.config.ts tsconfig.json eslint.config.mjs postcss.config.mjs tailwind.config.ts ./
COPY public ./public
COPY src ./src
COPY prisma/schema.postgresql.prisma ./prisma/schema.prisma
COPY prisma/migrations-postgresql ./prisma/migrations
RUN DATABASE_URL="postgresql://build:build@127.0.0.1:5432/build" bunx prisma generate --schema prisma/schema.prisma \
    && NODE_ENV=production DATABASE_URL="postgresql://build:build@127.0.0.1:5432/build" bun run build

FROM node:22-bookworm-slim AS runner
ENV NODE_ENV=production
ENV PORT=3000
ENV HOSTNAME=0.0.0.0
WORKDIR /app

RUN apt-get update \
    && apt-get install --yes --no-install-recommends clamav-daemon ca-certificates curl gosu openssl \
    && rm -rf /var/lib/apt/lists/* /var/cache/apt/* \
    && groupadd --gid 1001 carmaze \
    && useradd --uid 1001 --gid carmaze --home-dir /app --shell /usr/sbin/nologin carmaze

COPY --from=builder --chown=1001:1001 /app/.next/standalone ./
COPY --from=builder --chown=1001:1001 /app/.next/static ./.next/static
COPY --from=builder --chown=1001:1001 /app/public ./public
COPY --from=builder --chown=1001:1001 /app/node_modules ./node_modules
COPY --from=builder --chown=1001:1001 /app/prisma/schema.prisma ./prisma/schema.prisma
COPY --from=builder --chown=1001:1001 /app/prisma/migrations ./prisma/migrations
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod 0555 /usr/local/bin/docker-entrypoint.sh

RUN mkdir -p /app/storage/uploads /app/storage/backups \
    && chown -R 1001:1001 /app/storage

EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=45s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
CMD ["node", "server.js"]
