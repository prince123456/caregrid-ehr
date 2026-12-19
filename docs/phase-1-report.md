# Phase 1 report: Foundation

**Scope (spec §16.1):** monorepo, Docker, Postgres + RLS, auth/MFA, tenancy model, RBAC/ABAC,
audit log, PHI-redacting logger.

## What was built

| Area                    | Delivered                                                                                                                                                                                                                                            |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Monorepo                | pnpm workspaces (`apps/api`, `packages/shared`, `infra/docker`), strict TypeScript, ESLint (bans `console`), Prettier                                                                                                                                |
| Database                | Prisma 7 schema for organizations, facilities, departments, users, role assignments, MFA factors, recovery codes, login challenges, sessions, patients (minimal), care relationships, break-the-glass events, compliance alerts, audit events        |
| Row-Level Security      | Policies on every table; least-privilege `caregrid_app` role (no DELETE anywhere); transaction-local context; API refuses to start with a privileged role                                                                                            |
| Audit log               | Append-only, hash-chained via DB trigger, server-timestamped, gap-free sequence; `audit_verify_chain()` detects edits and tail deletion; denials audited; fail-closed                                                                                |
| Clinical data integrity | DELETE blocked by trigger; `patients_history` via generic `capture_history()` trigger (reused for all clinical tables later)                                                                                                                         |
| Authentication          | Password (scrypt) + TOTP (RFC 6238, replay-protected), forced enrolment for staff, 10 single-use recovery codes, OIDC adapter (Keycloak/Okta/Entra) requiring MFA evidence, no JIT users                                                             |
| Sessions                | Server-side; 15-minute staff idle timeout with per-facility override; 12-hour absolute; list + revoke own sessions; lockout after 5 failures for 15 minutes                                                                                          |
| Tenancy                 | Facility switcher via `X-Organization-Id` / `X-Facility-Id`; multi-organization providers; facility-scoped roles; Super Admin platform scope                                                                                                         |
| RBAC / ABAC             | 19-role permission matrix; ABAC policy with care relationships at affiliated facilities, minimum-necessary categories, sensitivity-label rule table (psychotherapy, Part 2, HIV, genetic, reproductive, minor-confidential, VIP), proxy restrictions |
| Break-the-glass         | Reason code + justification, 60-minute read-only window, HIGH compliance alert, flagged audit, manual end                                                                                                                                            |
| Compliance              | Alerts queue (break-the-glass, VIP access), audit search, "who viewed this record" report, chain verification endpoint                                                                                                                               |
| PHI-safe logging        | Key + pattern redaction on every record, query stripping, PHI-in-URL rejection, PHI-safe error bodies                                                                                                                                                |
| Encryption              | Envelope encryption (AES-256-GCM, per-value data keys, context-bound AAD, key rotation) behind a KMS adapter; blind indexes                                                                                                                          |
| Infra                   | `docker-compose.yml` (Postgres 16, Redis, Keycloak 26 with realm, one-shot migrate+seed, API image), GitHub Actions CI (lint, format, typecheck, tests, `pnpm audit`, gitleaks, Trivy, compose build + ZAP baseline)                                 |
| Docs                    | README, ARCHITECTURE, SECURITY, HIPAA_CONTROLS_MATRIX, policy assumptions                                                                                                                                                                            |

### API surface (all under `/api/v1`)

`POST auth/login`, `auth/mfa/verify`, `auth/mfa/enroll/start`, `auth/mfa/enroll/confirm`,
`auth/oidc/session`, `auth/logout`; `GET auth/me`, `auth/sessions`; `POST auth/sessions/:id/revoke`;
`GET patients/:id`, `patients/:id/access`; `POST patients/:id/break-glass`,
`patients/:id/break-glass/end`, `patients/:id/care-relationships`; `GET audit/events`,
`audit/verify`, `audit/patients/:id/access-report`; `GET compliance/alerts`,
`POST compliance/alerts/:id/acknowledge`; `GET admin/organizations`; `GET /health/live`, `/health/ready`.

## How to run

See [README](../README.md): `docker compose up --build`, or local Node + Postgres 16 with
`pnpm db:migrate && pnpm db:seed && pnpm --filter @caregrid/api dev`.

## Tests (all passing)

| Suite                                                                                                                                       | Tests   | Coverage (lines) |
| ------------------------------------------------------------------------------------------------------------------------------------------- | ------- | ---------------- |
| `packages/shared` unit (policy, RBAC, redaction/logger, crypto, TOTP RFC vectors, audit chain)                                              | 52      | 99.6%            |
| `apps/api` unit (config)                                                                                                                    | 3       |                  |
| `apps/api` integration: RLS proofs (direct SQL as the runtime role)                                                                         | 23      |                  |
| `apps/api` integration: HTTP pipeline (auth, MFA, lockout, idle timeout, tenancy, RBAC/ABAC, break-the-glass, VIP, Super Admin, compliance) | 29      |                  |
| `apps/api` integration: OIDC against a local issuer (discovery + JWKS, RS256)                                                               | 5       |                  |
| `apps/api` integration: startup refuses privileged DB roles                                                                                 | 1       |                  |
| **Total**                                                                                                                                   | **113** | API 95.5% lines  |

RLS proofs include: no PHI without context; org A cannot read, insert, move or update org B rows
even with no `WHERE`; platform scope sees orgs but zero PHI; context does not leak through pooled
connections; sessions/MFA private to owner; no DELETE grants; hash chain matches an independent
TypeScript recomputation, stays gap-free under 20 concurrent writers, rejects forged
hash/seq/timestamp, and detects superuser tampering and tail deletion.

## Not verified in this environment

- `docker compose up` and the API image build: Docker's daemon was not available where this was
  built, so the compose file was only validated with `docker compose config`. Tests ran against a
  local PostgreSQL 16 (`TEST_PG_ADMIN_URL`); the Testcontainers path is wired but was not executed.
- Keycloak realm import and its `amr` mapper output: the OIDC adapter was tested against a local
  RS256 issuer, not a live Keycloak.
- The CI workflow has not run on GitHub yet.

## Open risks

1. **Audit write serialization.** The chain head row lock is held until the inserting transaction
   commits. Audit writes use their own short transactions, but at high volume this is a
   throughput ceiling. Mitigation path: per-organization chains or batched sealing.
2. **Every request writes to the DB twice** (session `last_seen_at` + audit). Fine for now; Phase 2
   may move `last_seen_at` to Redis with periodic flush, against the p95 < 300 ms target.
3. **WebAuthn/passkeys** are modelled (`MfaFactorType.WEBAUTHN`) but not implemented. Planned with
   the Phase 2 admin console.
4. **Anomaly detection** for bulk and off-hours access is not built yet (VIP and break-the-glass
   alerts are). Planned for Phase 2.
5. **AWS KMS adapter** is not implemented; local master keys only. Planned for Phase 11.
6. **`app.authn` scope** lets the authentication service read any session or credential row.
   That is by design (login happens before a user is known) but makes that service the most
   sensitive code path; it is isolated in `auth/` and covered by tests.
7. **Patients table is minimal** (name, DOB, MRN, labels) so ABAC can be exercised. Phase 4
   replaces it with full registration, EMPI and field-level encryption.
8. **Prisma 7 / NestJS 12 / Vitest 4** are recent majors; pinned in the lockfile.
9. **One unexplained test-run failure** (24 HTTP tests failing together) occurred once during
   development and did not recur in 7 subsequent full runs. Worth watching in CI.

## Spec deviations

None to the architecture. Two small, reversible choices to confirm:

- Validation uses **zod** rather than class-validator (ESM-native, one schema for types and checks).
- Patient-data routes require a generic `patient:access` permission at the RBAC layer and leave
  category decisions (and break-the-glass) to the ABAC policy, so emergency access works for roles
  without standing PHI permissions (e.g. Super Admin).
