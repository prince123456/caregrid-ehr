#!/bin/sh
# Container entrypoint: runtime role → migrations → idempotent demo seed → API.
set -eu
if [ -n "${APP_DB_PASSWORD:-}" ] && [ -z "${DATABASE_URL:-}" ]; then
  DATABASE_URL="$(node dist/ops/bootstrap-db.js)"
  export DATABASE_URL
fi
DATABASE_URL="${DATABASE_URL:?DATABASE_URL or APP_DB_PASSWORD is required}"
npx prisma migrate deploy
if [ "${SEED_DEMO_DATA:-false}" = "true" ]; then
  npx tsx prisma/seed.ts
fi
exec node dist/main.js
