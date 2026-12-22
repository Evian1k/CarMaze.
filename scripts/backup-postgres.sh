#!/bin/sh
set -eu

: "${POSTGRES_USER:=carmaze}"
: "${POSTGRES_DB:=carmaze}"
: "${BACKUP_DIR:=/app/storage/backups}"

mkdir -p "$BACKUP_DIR"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
file="$BACKUP_DIR/carmaze-${stamp}.dump"
pg_dump -Fc -h postgres -U "$POSTGRES_USER" "$POSTGRES_DB" > "$file"
chmod 0600 "$file"
printf '%s\n' "$file"
