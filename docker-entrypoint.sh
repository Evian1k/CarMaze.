#!/bin/sh
set -eu

# Keep migration and migration-state writes out of application image internals.
# The entrypoint runs migrations once; application processes must be read-only
# with respect to schema deployment.
if [ "${RUN_MIGRATIONS:-true}" = "true" ]; then
  /app/node_modules/.bin/prisma migrate deploy --schema /app/prisma/schema.prisma
fi

mkdir -p /app/storage/uploads /app/storage/backups
chown -R 1001:1001 /app/storage
exec gosu 1001:1001 "$@"
