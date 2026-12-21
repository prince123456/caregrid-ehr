# syntax=docker/dockerfile:1.7
# One image: the NestJS API (+ Socket.IO telehealth signaling) serving the static Next.js web app.
FROM node:22-alpine AS build
RUN corepack enable
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/feature-flags/package.json packages/feature-flags/
COPY packages/fhir/package.json packages/fhir/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile
COPY packages packages
COPY apps/api apps/api
COPY apps/web apps/web
COPY infra/docker/start.sh infra/docker/start.sh
ENV NEXT_TELEMETRY_DISABLED=1
# `prisma generate` loads prisma.config.ts, which reads this variable. No database is contacted at
# build time; the real URL is provided at runtime.
ENV MIGRATION_DATABASE_URL=postgresql://build:build@localhost:5432/build
RUN pnpm --filter @caregrid/shared build \
 && pnpm --filter @caregrid/feature-flags build \
 && pnpm --filter @caregrid/fhir build \
 && pnpm --filter @caregrid/api build \
 && pnpm --filter @caregrid/web build \
 && pnpm --filter @caregrid/api deploy --prod --legacy /out \
 && cp -r apps/api/dist apps/api/prisma apps/api/prisma.config.ts /out/ \
 && mkdir -p /out/src && cp -r apps/api/src/generated /out/src/ \
 && cp -r apps/web/out /out/web \
 && cp infra/docker/start.sh /out/start.sh

FROM node:22-alpine AS runtime
ENV NODE_ENV=production WEB_DIST_DIR=/app/web TRUST_PROXY=true
WORKDIR /app
RUN apk add --no-cache tini && addgroup -S caregrid && adduser -S caregrid -G caregrid
COPY --from=build --chown=caregrid:caregrid /out /app
USER caregrid
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --retries=6 CMD wget -qO- http://127.0.0.1:${PORT:-3000}/health/ready || exit 1
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["/app/start.sh"]
