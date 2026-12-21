# CareGrid EHR

Multi-tenant, cloud-native EHR platform for US health systems: multi-facility providers, strict
HIPAA / 42 CFR Part 2 privacy, telehealth, AI-assisted consent and full revenue-cycle management.

> **Status: Phase 1 of 11 (Foundation).** See [docs/phase-1-report.md](docs/phase-1-report.md) for
> what exists today and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the design.
> All data in this repository is synthetic. Never load real patient data into a development environment.

## Repository layout

| Path                | What it is                                                                     |
| ------------------- | ------------------------------------------------------------------------------ |
| `apps/api`          | NestJS API (modular monolith): auth/MFA, tenancy, RBAC/ABAC, audit, compliance |
| `apps/api/prisma`   | Prisma schema, SQL migrations (RLS, audit chain), synthetic seed               |
| `packages/shared`   | Access policy, role matrix, PHI-redacting logger, envelope encryption, TOTP    |
| `infra/docker`      | API image, Postgres role bootstrap, Keycloak realm                             |
| `.github/workflows` | CI: lint, typecheck, tests, dependency/secret/IaC scans, build + ZAP baseline  |

Later phases add `apps/staff-web`, `apps/patient-portal`, `apps/realtime`, `packages/feature-flags`,
`packages/fhir`, `packages/x12` and `infra/terraform`.

## Run it

### Option A: everything in Docker

```bash
docker compose up --build
# API ready:   curl http://localhost:3000/health/ready
# Keycloak:    http://localhost:8080 (admin / admin, realm "caregrid")
```

The `migrate` service applies migrations and loads the synthetic seed before the API starts.

### Option B: local Node + your own Postgres 16

```bash
pnpm install
# Create roles/databases once (as a Postgres superuser):
psql -U postgres -c "CREATE ROLE caregrid_owner LOGIN PASSWORD 'owner_dev_pw';" \
                 -c "CREATE ROLE caregrid_app LOGIN PASSWORD 'app_dev_pw' NOBYPASSRLS;" \
                 -c "CREATE DATABASE caregrid OWNER caregrid_owner;"
cp apps/api/.env.example apps/api/.env
pnpm --filter @caregrid/shared build
pnpm db:migrate && pnpm db:seed
pnpm --filter @caregrid/api dev          # http://localhost:3000
```

### Sign in (local password + TOTP)

Every persona uses password `Summit-Demo-Pass-2026` and the demo TOTP secret
`JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP` (`pnpm --filter @caregrid/api totp` prints the current code).
`new.nurse@summit.test` has no MFA yet and is forced through enrolment on first login.

```bash
curl -s localhost:3000/api/v1/auth/login -H 'content-type: application/json' \
  -d '{"email":"maya.patel@summit.test","password":"Summit-Demo-Pass-2026"}'
# -> {"status":"MFA_REQUIRED","challengeToken":"..."}
curl -s localhost:3000/api/v1/auth/mfa/verify -H 'content-type: application/json' \
  -d '{"challengeToken":"<token>","code":"<6 digits>"}'
# -> {"accessToken":"...","idleTimeoutSeconds":900,...}
curl -s localhost:3000/api/v1/patients/3b000000-0000-4000-8000-000000000001 \
  -H "authorization: Bearer <accessToken>" \
  -H "x-organization-id: 0b6f4a8e-0000-4000-8000-000000000001" \
  -H "x-facility-id: 1f000000-0000-4000-8000-000000000001"
```

| Persona              | Email                    | Shows                                                    |
| -------------------- | ------------------------ | -------------------------------------------------------- |
| Super Admin          | superadmin@caregrid.test | Platform scope; no PHI without break-the-glass           |
| Compliance officer   | compliance@summit.test   | Audit search, access reports, alerts, chain verification |
| Dr. Maya Patel       | maya.patel@summit.test   | Facility-scoped roles at Denver, Cheyenne, Virtual       |
| Dr. James Okafor     | james.okafor@summit.test | Works in **both** organizations                          |
| Sarah Kim, NP        | sarah.kim@summit.test    | Behavioral health (psychotherapy permissions)            |
| Dr. Alex Rivera (ED) | ed.physician@summit.test | Non-care-team physician: break-the-glass                 |
| Front desk           | frontdesk@summit.test    | Demographics/insurance only (minimum necessary)          |
| Billing              | billing@summit.test      | Billing category only                                    |
| Org admin (Summit)   | admin@summit.test        | Care-team management                                     |

## Test

```bash
pnpm test                         # all packages, with coverage
# API integration tests use Testcontainers (Docker) by default, or an existing server:
TEST_PG_ADMIN_URL=postgresql://postgres:<pw>@localhost:5432/postgres pnpm --filter @caregrid/api test
```

## Release 1 (staff web app + telehealth)

See [docs/release-1.md](docs/release-1.md) for features, the one-click Render demo deploy and demo logins.

```bash
pnpm --filter @caregrid/web build   # static export to apps/web/out
WEB_DIST_DIR=apps/web/out DEMO_MODE=true pnpm --filter @caregrid/api start
```

## Documents

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): request pipeline, tenancy, data model, diagrams
- [SECURITY.md](SECURITY.md): security model and reporting
- [HIPAA_CONTROLS_MATRIX.md](HIPAA_CONTROLS_MATRIX.md): Security Rule safeguards → implementing controls
- [docs/policy-assumptions.md](docs/policy-assumptions.md): regulatory assumptions held in rule tables
- [docs/phase-1-report.md](docs/phase-1-report.md): Phase 1 deliverables, tests and open risks
