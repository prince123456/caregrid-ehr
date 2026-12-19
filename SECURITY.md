# Security

CareGrid processes protected health information (PHI). This document describes the security
model as built so far (Phase 1) and the rules every contributor must follow.

## Reporting a vulnerability

Do not open a public issue. Email the security contact listed in the repository settings with
steps to reproduce. Never include real PHI in a report.

## Non-negotiable engineering rules

1. **No real PHI** in code, seeds, tests, fixtures, logs, prompts or tickets. Seeds are synthetic.
2. **Every endpoint goes through the shared pipeline** (auth → tenant → feature flag → permission →
   audit). Never re-implement these checks per route. Tenant-scoped routes must declare permissions
   (`@RequirePermissions`); undeclared routes are refused.
3. **Patient data only through `PatientAccessService.authorize`** before it is read or written.
4. **Database access only through `PrismaService`** (`tenant`, `self`, `authn`). Never connect as
   the schema owner at runtime; the API refuses to start if you do.
5. **Never log with `console.*`** (lint error). Use `createLogger`, which redacts PHI.
6. **No PHI in URLs.** Requests with PHI-looking query keys are rejected (`PHI_IN_URL`).
7. **Rules that vary by state or organization go in rule tables**, with the assumption documented
   in `docs/policy-assumptions.md`.
8. **AI output is never final** without a human signature (Phases 7–8).

## Controls in place (Phase 1)

| Area               | Control                                                                                                             | Where                                                        |
| ------------------ | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Tenant isolation   | PostgreSQL RLS on every table, transaction-local context, least-privilege runtime role                              | `prisma/migrations/*_security`, `database/prisma.service.ts` |
| Authentication     | scrypt passwords (N=2^17), TOTP MFA (RFC 6238) with replay protection, recovery codes, OIDC with MFA evidence       | `auth/*`, `packages/shared/src/crypto`                       |
| Sessions           | Server-side sessions, 15-minute staff idle timeout (per-facility override), 12-hour absolute, self-service revoke   | `auth/session.service.ts`, `tenancy/tenant.guard.ts`         |
| Brute force        | Lockout after 5 failures for 15 minutes; generic errors (no account enumeration); constant-work for unknown users   | `auth/local-auth.service.ts`                                 |
| Authorization      | RBAC role matrix + ABAC (care relationship, minimum necessary, sensitivity labels, proxies)                         | `packages/shared/src/rbac.ts`, `access-policy.ts`            |
| Emergency access   | Break-the-glass: reason + justification, 60-minute window, immediate HIGH alert, flagged audit                      | `access/patient-access.service.ts`                           |
| Super Admin        | No PHI permissions; PHI only via break-the-glass inside an organization                                             | `rbac.ts`, RLS policies                                      |
| Audit              | Append-only, hash-chained, server-timestamped; denials audited; fail-closed on write failure                        | `audit/*`, security migration                                |
| Encryption at rest | Envelope encryption (AES-256-GCM, per-value data keys, context-bound AAD) for MFA secrets; blind indexes for search | `packages/shared/src/crypto`                                 |
| Transport          | HSTS, strict CSP, no-referrer, `no-store` caching; TLS terminates at the load balancer (Phase 11)                   | `bootstrap.ts`                                               |
| Logging            | Key- and pattern-based PHI redaction on every log record, URL query stripping                                       | `packages/shared/src/redaction.ts`                           |
| Errors             | No stack traces or echoed input in responses; request id for correlation                                            | `common/exception.filter.ts`                                 |
| Supply chain       | Lockfile installs, `pnpm audit`, gitleaks, Trivy, ZAP baseline in CI                                                | `.github/workflows/ci.yml`                                   |

## Key management

- Local development uses `LocalKeyManagementService` with master keys from the environment
  (`id:base64` list; first is active, older ones still decrypt, enabling rotation).
- Production binds an AWS KMS adapter behind the same `KeyManagementService` interface (Phase 11).
- `SESSION_SIGNING_KEY` and `BLIND_INDEX_KEY` come from the secrets manager in production. Values
  in `.env.example` and `docker-compose.yml` are public development placeholders.

## Known gaps (tracked)

See "Open risks" in [docs/phase-1-report.md](docs/phase-1-report.md).
