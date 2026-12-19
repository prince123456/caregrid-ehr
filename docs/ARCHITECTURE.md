# Architecture

CareGrid is a modular monolith (NestJS) backed by PostgreSQL 16, with tenant isolation enforced in
the database. This document covers what exists after **Phase 1 (Foundation)**; each later phase
extends it.

## Request pipeline

Every request passes the same shared components, in this order. No route re-implements them
(spec §17).

```mermaid
flowchart LR
  A[RequestContextMiddleware<br/>request id, reject PHI in URL] --> B[AuthGuard<br/>session + MFA]
  B --> C[TenantGuard<br/>org / facility, roles]
  C --> D[FeatureFlagGuard<br/>Phase 2]
  D --> E[PermissionGuard<br/>RBAC, fail-closed]
  E --> F[Controller]
  F --> G[PatientAccessService<br/>ABAC per patient]
  G --> H[(PostgreSQL<br/>RLS per transaction)]
  F --> I[AuditInterceptor<br/>success, fail-closed]
  B & C & E & G -.denied.-> J[AuditExceptionFilter<br/>denial audit, PHI-safe error]
```

| Step | Component                                   | Decides                                                                                                           |
| ---- | ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| 1    | `AuthGuard`                                 | Valid server-side session; staff sessions must be MFA-verified                                                    |
| 2    | `TenantGuard`                               | `X-Organization-Id` / `X-Facility-Id` (facility switcher) → roles the user holds there; per-facility idle timeout |
| 3    | `FeatureFlagGuard`                          | Phase 2 (403 `FEATURE_DISABLED`)                                                                                  |
| 4    | `PermissionGuard`                           | Route's declared permissions; routes without a declaration are refused                                            |
| 5    | `PatientAccessService`                      | Care relationship, break-the-glass, sensitivity labels, minimum necessary                                         |
| 6    | `AuditInterceptor` / `AuditExceptionFilter` | Every authenticated request is audited before the response is released                                            |

## Tenancy and Row-Level Security

```mermaid
flowchart TB
  P[Platform] --> O1[Organization: Summit] & O2[Organization: Lakeside]
  O1 --> F1[Denver Medical Center] & F2[Boulder Family Clinic] & F3[Cheyenne Specialty] & F4[Summit Virtual Care]
  O2 --> F5[Chicago Lakeside Hospital] & F6[Evanston Urgent Care]
  U[User: Dr. Okafor<br/>one global identity] -. RoleAssignment PHYSICIAN .-> F2
  U -. RoleAssignment PHYSICIAN .-> F5
```

- A **User** is a global identity. **RoleAssignment** grants a role in an organization, optionally
  narrowed to one facility. A provider at many facilities and organizations has one user and many
  assignments. (Phase 3 adds `Provider`, licenses and `ProviderFacilityAffiliation` on top.)
- The API connects as `caregrid_app`: not superuser, no `BYPASSRLS`, owns no tables. The API
  **refuses to start** otherwise (`PrismaService.assertLeastPrivilege`).
- Each unit of work runs in a transaction that first calls `set_config(..., true)` for
  `app.user_id`, `app.org_id`, `app.facility_id`, `app.platform`, `app.authn`. Settings are
  transaction-local, so pooled connections cannot leak a tenant.
- Policies: PHI tables (`patients`, `care_relationships`, `break_glass_events`, …) require
  `organization_id = app.org_id`. Platform scope does **not** unlock PHI. Credentials and sessions
  are visible only to their owner or to the authentication service.
- No table grants `DELETE` to the runtime role; clinical tables also block DELETE by trigger and
  record every change in `<table>_history`.

## Audit log

`audit_events` is append-only and hash-chained:

- `BEFORE INSERT` trigger (`SECURITY DEFINER`) locks the single-row `audit_chain_head`, assigns
  `seq = last_seq + 1`, sets `occurred_at` to server time, and computes
  `hash = SHA-256(prev_hash || '|' || audit_payload(row))`.
- `UPDATE`, `DELETE`, `TRUNCATE` are revoked from the app and rejected by trigger for everyone.
- `audit_verify_chain()` recomputes the chain and compares it with the head, detecting edits,
  deletions and truncation of the tail. `@caregrid/shared` has a TypeScript twin for offline
  verification of exported archives.
- Each event records user, roles, organization, facility, patient, resource, action, outcome,
  reason, IP, user agent, request id and flags (`BREAK_GLASS_ACCESS`, `FLAG_FOR_REVIEW`, …).

## Authentication

| Mode                      | Flow                                                                                                                                                                                                                                                                                     |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Local (`AUTH_MODE=local`) | Password (scrypt) → login challenge → TOTP or single-use recovery code → session. Staff without MFA are forced through TOTP enrolment. Lockout after 5 failures for 15 minutes.                                                                                                          |
| OIDC (`oidc`/`both`)      | Staff web does authorization-code + PKCE with Keycloak / Okta / Entra ID; the API verifies the ID token (issuer, audience, signature via JWKS), requires MFA evidence (`acr`/`amr`) for staff, maps to a provisioned user, and issues a CareGrid session. No just-in-time user creation. |

Sessions are server-side rows (idle timeout 15 minutes for staff, configurable per facility;
absolute lifetime 12 hours). The bearer token only carries the session id, so revocation,
lockout and disablement take effect on the next request.

## Packages

- `@caregrid/shared`: role/permission matrix, ABAC policy (`evaluateAccess`) with a configurable
  sensitivity rule table, PHI redaction + logger, envelope encryption (`FieldCipher` over a KMS
  adapter), TOTP, password hashing, audit-chain helpers. Pure and fully unit-tested.
