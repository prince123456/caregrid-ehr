# Policy assumptions

Regulations that are ambiguous or vary by state live in rule tables, never in branching code.
This file records the defaults and why. Each entry names the table that holds it.

## Sensitivity labels (`DEFAULT_SENSITIVITY_RULES`, packages/shared/src/access-policy.ts)

| Label                                   | Default                                                                                           | Rationale / assumption                                                                                                                                                                                                      |
| --------------------------------------- | ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PSYCHOTHERAPY_NOTE`                    | Author-only (plus explicit shares); not unlockable by break-the-glass; never visible to proxies   | HIPAA §164.508(a)(2) gives psychotherapy notes special protection; emergency treatment rarely requires them.                                                                                                                |
| `SUD_PART2`                             | Care relationship required; break-the-glass allowed; redisclosure-notice obligation on any output | 42 CFR §2.51 permits disclosure to medical personnel in a bona fide medical emergency; §2.32 requires the redisclosure notice.                                                                                              |
| `HIV`, `GENETIC`, `REPRODUCTIVE_HEALTH` | Care relationship required (administrative roles cannot see them); break-the-glass allowed        | Several states restrict these categories; the strictest common denominator is applied until per-state tables land in Phase 4. Reproductive-health attestation (HIPAA 2024 rule) applies to disclosures, handled in Phase 4. |
| `MINOR_CONFIDENTIAL`                    | Care relationship required; hidden from proxies                                                   | Adolescent-consented services are hidden from parent proxies; the age bands per state come from the proxy rule table in Phase 4.                                                                                            |
| `VIP_RESTRICTED`                        | Normal access rules; every access flagged for review and raises a compliance alert                | Spec §3.                                                                                                                                                                                                                    |

## Break-the-glass

| Setting       | Default                                                                    | Where                                          |
| ------------- | -------------------------------------------------------------------------- | ---------------------------------------------- |
| Duration      | 60 minutes (`BREAK_GLASS_MINUTES`, 5–480)                                  | config                                         |
| Scope         | Read-only; demographics, insurance, clinical; never psychotherapy          | `BREAK_GLASS_CATEGORIES`                       |
| Who           | Physicians, NPs, PAs, RNs, BH clinicians, compliance officers, Super Admin | `BREAK_GLASS_ROLES` / `Permission.BREAK_GLASS` |
| Justification | Reason code + at least 20 characters of free text                          | API validation                                 |

## Sessions and lockout

| Setting                    | Default                                       | Rationale                                     |
| -------------------------- | --------------------------------------------- | --------------------------------------------- |
| Staff idle timeout         | 15 minutes, facility may set a stricter value | Spec §6; §164.312(a)(2)(iii) automatic logoff |
| Patient/proxy idle timeout | 30 minutes                                    | Portal usability; adjustable                  |
| Absolute session lifetime  | 12 hours                                      | One clinical shift                            |
| Lockout                    | 5 failures → 15 minutes                       | Common NIST/CMS baseline; configurable        |
