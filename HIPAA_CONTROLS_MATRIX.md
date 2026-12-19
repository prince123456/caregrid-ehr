# HIPAA Security Rule → Controls Matrix

Maps each HIPAA Security Rule standard (45 CFR §164.308, §164.310, §164.312) to the control that
implements it. **Status** reflects the codebase after Phase 1. "Planned" names the phase that
delivers it; "Org" means an organizational policy outside the code.

## Administrative safeguards (§164.308)

| Standard                                | Implementation spec                                | Control                                                                                                           | Status                                                                       |
| --------------------------------------- | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Security management process (a)(1)      | Risk analysis, risk management                     | Threat model per phase; open-risk register in phase reports                                                       | Partial (Phase 1 report)                                                     |
|                                         | Sanction policy                                    | Org                                                                                                               | Org                                                                          |
|                                         | Information system activity review                 | Hash-chained audit log; compliance audit search (`GET /audit/events`), access reports, alerts queue               | Implemented                                                                  |
| Assigned security responsibility (a)(2) |                                                    | `COMPLIANCE_OFFICER` role with audit + alert permissions                                                          | Implemented                                                                  |
| Workforce security (a)(3)               | Authorization/supervision, clearance, termination  | Provisioned users only (no JIT); role assignments with `revoked_at`; disabled users lose sessions on next request | Implemented                                                                  |
| Information access management (a)(4)    | Access authorization, establishment & modification | RBAC matrix + facility-scoped role assignments; ABAC care-relationship rule; minimum necessary categories         | Implemented                                                                  |
| Security awareness & training (a)(5)    | Log-in monitoring                                  | `LOGIN_FAILED`, `ACCOUNT_LOCKED`, `MFA_FAILED` audit events                                                       | Implemented                                                                  |
|                                         | Password management                                | NIST 800-63B style policy (`checkPasswordPolicy`), scrypt hashing                                                 | Implemented (policy enforced on password set flows in Phase 2 admin console) |
| Security incident procedures (a)(6)     | Response & reporting                               | Compliance alerts (break-the-glass, VIP access, audit-chain break); anomaly detection for bulk/off-hours access   | Partial (bulk/off-hours: Phase 2)                                            |
| Contingency plan (a)(7)                 | Backup, DR, emergency mode                         | RDS PITR, cross-region backups; break-the-glass = emergency access procedure                                      | Break-the-glass implemented; infra Phase 11                                  |
| Evaluation (a)(8)                       |                                                    | CI security scans (audit, gitleaks, Trivy, ZAP); RLS proof tests                                                  | Implemented                                                                  |
| BA contracts (b)(1)                     |                                                    | `organizations.baa_on_file` / `baa_signed_at`; vendor adapters only to BAA-covered services                       | Data model implemented; enforcement Phase 2                                  |

## Physical safeguards (§164.310)

| Standard                            | Control                                                                              | Status                               |
| ----------------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------ |
| Facility access controls (a)(1)     | AWS HIPAA-eligible data centers (inherited)                                          | Phase 11 / inherited                 |
| Workstation use & security (b), (c) | 15-minute idle timeout (per-facility override), session list & remote revoke         | Implemented                          |
| Device & media controls (d)(1)      | Encrypted EBS/RDS/S3 (SSE-KMS); no PHI on client storage (`Cache-Control: no-store`) | Header implemented; storage Phase 11 |

## Technical safeguards (§164.312)

| Standard                            | Implementation spec                | Control                                                                                                                                            | Status                              |
| ----------------------------------- | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| Access control (a)(1)               | Unique user identification (R)     | Global `users.id`; one identity per person across organizations                                                                                    | Implemented                         |
|                                     | Emergency access procedure (R)     | Break-the-glass: reason + justification, 60-minute window, read-only, immediate alert, flagged audit                                               | Implemented                         |
|                                     | Automatic logoff (A)               | Server-enforced idle timeout; per-facility stricter values                                                                                         | Implemented                         |
|                                     | Encryption and decryption (A)      | Envelope encryption (AES-256-GCM) for secrets and sensitive fields; KMS adapter                                                                    | Implemented (more fields Phase 4)   |
|                                     | Tenant isolation                   | PostgreSQL RLS; least-privilege runtime role; startup check                                                                                        | Implemented                         |
| Audit controls (b)                  |                                    | Append-only, hash-chained `audit_events`; every authenticated request and every denial; verification function; ≥ 6-year retention (no delete path) | Implemented (archival job Phase 11) |
| Integrity (c)(1)                    | Mechanism to authenticate ePHI (A) | No hard deletes; `*_history` tables; audit chain; signed notes + addenda (Phase 5)                                                                 | Partial                             |
| Person or entity authentication (d) |                                    | Password + TOTP MFA (staff mandatory), OIDC with MFA evidence, recovery codes, lockout                                                             | Implemented (WebAuthn Phase 2)      |
| Transmission security (e)(1)        | Integrity controls, encryption     | TLS 1.2+ at ALB/CloudFront, HSTS; DTLS-SRTP for media (Phase 6)                                                                                    | HSTS implemented; TLS Phase 11      |

## Related Privacy Rule / Part 2 controls

| Requirement                          | Control                                                                                                       | Status                                       |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| Minimum necessary (§164.502(b))      | Data categories per role (`DEMOGRAPHICS`, `INSURANCE`, `CLINICAL`, `PSYCHOTHERAPY`, `BILLING`)                | Implemented                                  |
| Psychotherapy notes (§164.508(a)(2)) | `PSYCHOTHERAPY_NOTE` label: author-only, not reachable by break-the-glass                                     | Implemented (policy)                         |
| 42 CFR Part 2                        | `SUD_PART2` label: care relationship required, redisclosure-notice obligation; emergency disclosure per §2.51 | Policy implemented; consent workflow Phase 4 |
| Accounting of disclosures (§164.528) | `DISCLOSE` audit action; disclosure entity                                                                    | Phase 4                                      |
