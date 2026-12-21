# CareGrid Release 1: staff web app, telehealth, notes, FHIR, eCR

Release 1 follows the market analysis (see the project's Claude Doc). It turns the Phase 1
foundation into a usable product for an outpatient / telehealth practice.

## What is in it

| Area             | What works                                                                                                                                                                                                                                                                                 |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Roles            | Super admin (platform), org admin, physician / NP / PA, behavioral health, front desk, scheduler, compliance. Every endpoint: auth → tenant → feature flag → permission → audit.                                                                                                           |
| Scheduling       | Day view per facility, booking with double-booking and 30-minute travel-buffer checks, check-in, cancel, no-show.                                                                                                                                                                          |
| Telehealth       | Video and audio-only visits over WebRTC. Patient link (token in URL fragment, stored hashed), DOB identity check, patient location state vs provider licence (incl. IMLC / PSYPACT), telehealth consent, waiting room + admit, chat with read receipts, live transcript only with consent. |
| Visit notes      | SOAP editor, AI draft (mock by default, Claude with a BAA), attestation sign, immutable after signing (API + database trigger), addenda, edit-percentage metric on AI drafts.                                                                                                              |
| Billing hand-off | Ending a visit sets POS 02/10 and modifier 95/93, encounter moves to READY_TO_BILL once signed.                                                                                                                                                                                            |
| FHIR             | R4 US Core read API: Patient, Encounter, Condition, Observation, DocumentReference, Practitioner, Organization, CapabilityStatement.                                                                                                                                                       |
| eCR              | Reportable-condition trigger table (RCTC subset) → eICR FHIR Bundle → sandbox reportability response, visible to compliance.                                                                                                                                                               |
| Admin            | Users, roles, revoke; feature flags with org/facility overrides and kill switch; super admin onboards organizations.                                                                                                                                                                       |
| Compliance       | Alerts, eCR reports, audit trail with hash-chain verification.                                                                                                                                                                                                                             |

## Deploy the demo on Render (synthetic data only)

1. Push this repository to GitHub.
2. In Render: **New → Blueprint**, choose the repository. `render.yaml` creates a Postgres 16
   database and one Docker web service, and generates all secrets.
3. Wait for the first deploy (migrations + demo seed run in `infra/docker/start.sh`).
4. Open the service URL. The login page lists the demo accounts.

Notes:

- The free plan sleeps after inactivity (first request takes ~1 minute) and free Postgres expires
  after 30 days. Use a paid plan for anything longer-lived.
- `DEMO_MODE=true` exposes the demo password and TOTP helper. It must be `false` for any
  real deployment.
- No TURN server is configured. Most home and office networks connect over STUN; strict
  corporate or mobile networks need TURN (`TURN_URLS` + `TURN_SHARED_SECRET`).
- Render is not covered by a HIPAA BAA on these plans. **No real patient data.** Production with
  real PHI is Release 3 (AWS + BAA), see the market analysis.

## Demo accounts

Password `Summit-Demo-Pass-2026`, TOTP secret `JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP` (or use the
"Fill demo code" button on the login page while `DEMO_MODE=true`).

| Role        | Email                    |
| ----------- | ------------------------ |
| Super admin | superadmin@caregrid.test |
| Org admin   | admin@summit.test        |
| Physician   | maya.patel@summit.test   |
| Physician   | james.okafor@summit.test |
| Front desk  | frontdesk@summit.test    |
| Compliance  | compliance@summit.test   |

## Try a video visit

1. Sign in as maya.patel@summit.test, open **Schedule**, press **Start visit** on the next video
   appointment.
2. Copy the patient link and open it in another browser or phone. Enter the patient's date of
   birth (shown on the chart), choose state CO, accept consent.
3. Back in the clinician tab, **Admit** the patient. Video, audio and chat connect.
4. Write or AI-draft the note, sign it, end the call and finish the visit.

## HIPAA controls in this release

- PHI encrypted at the field level (envelope encryption) with blind indexes for search.
- Row-level security per organization in PostgreSQL; the runtime role cannot bypass it.
- MFA for all staff; idle timeout; lockout; break-the-glass with reason and alert.
- Append-only, hash-chained audit log for every read and write of PHI.
- No PHI in URLs, query strings or logs (redaction + request guard).
- AI drafts are never final without a clinician's signed attestation.

## AI scribe with Claude

Set `AI_SCRIBE_PROVIDER=anthropic` and `ANTHROPIC_API_KEY`. Only do this after a BAA with
Anthropic covers the workload; until then the mock provider is used.
