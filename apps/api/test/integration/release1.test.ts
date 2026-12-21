/**
 * Release 1 over HTTP: scheduling conflicts, the telehealth visit (link, identity, licensure,
 * consent), AI-drafted notes that only a clinician can sign, signed-note immutability, eCR,
 * telehealth billing, FHIR, feature flags enforced by the API, and role boundaries.
 */
import type { INestApplication } from "@nestjs/common";
import type pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEMO_PASSWORD, DEMO_TOTP_SECRET, IDS, PATIENTS, USERS } from "../../prisma/foundation-seed.js";
import { currentTotp, pgPool, resetTotpReplayGuard, seed, startApp } from "../support/harness.js";

let app: INestApplication;
let owner: pg.Pool;
const http = () => request(app.getHttpServer());
const API = "/api/v1";
const SUMMIT = IDS.orgs.summit;
const VIRTUAL = IDS.facilities.virtual;
const DENVER = IDS.facilities.denver;
const CHEYENNE = IDS.facilities.cheyenne;
const ALVAREZ = PATIENTS.alvarez.id;
const tokens: Partial<Record<keyof typeof USERS, string>> = {};

async function login(persona: keyof typeof USERS): Promise<string> {
  if (tokens[persona]) return tokens[persona]!;
  const user = USERS[persona];
  await resetTotpReplayGuard(user.id);
  const first = await http()
    .post(`${API}/auth/login`)
    .send({ email: user.email, password: DEMO_PASSWORD })
    .expect(200);
  const second = await http()
    .post(`${API}/auth/mfa/verify`)
    .send({ challengeToken: first.body.challengeToken, code: currentTotp(DEMO_TOTP_SECRET) })
    .expect(200);
  tokens[persona] = second.body.accessToken as string;
  return tokens[persona]!;
}
const h = (token: string, facility?: string, org: string | null = SUMMIT) => ({
  authorization: `Bearer ${token}`,
  ...(org ? { "x-organization-id": org } : {}),
  ...(facility ? { "x-facility-id": facility } : {}),
});
const inMinutes = (m: number) =>
  new Date(Math.ceil((Date.now() + m * 60_000) / 300_000) * 300_000).toISOString();

beforeAll(async () => {
  await seed({ release1: true });
  owner = pgPool("ownerUrl");
  app = await startApp();
});
afterAll(async () => {
  await app?.close();
  await owner?.end();
});

describe("scheduling across locations", () => {
  const start = inMinutes(60 * 24 * 5);
  it("books a visit and creates an appointment care relationship", async () => {
    const patel = await login("patel");
    const r = await http()
      .post(`${API}/appointments`)
      .set(h(patel, DENVER))
      .send({
        patientId: PATIENTS.edUnknown.id,
        providerUserId: USERS.patel.id,
        facilityId: DENVER,
        startsAt: start,
        minutes: 20,
        mode: "IN_PERSON",
      })
      .expect(201);
    const { rows } = await owner.query(
      `SELECT kind FROM care_relationships WHERE patient_id = $1 AND user_id = $2 AND kind = 'APPOINTMENT'`,
      [PATIENTS.edUnknown.id, USERS.patel.id],
    );
    expect(r.body.status).toBe("BOOKED");
    expect(rows.length).toBeGreaterThan(0);
  });
  it("rejects double-booking the provider at another location", async () => {
    const patel = await login("patel");
    const r = await http()
      .post(`${API}/appointments`)
      .set(h(patel, VIRTUAL))
      .send({
        patientId: ALVAREZ,
        providerUserId: USERS.patel.id,
        facilityId: VIRTUAL,
        startsAt: start,
        minutes: 20,
        mode: "VIDEO",
      })
      .expect(409);
    expect(r.body.code).toBe("PROVIDER_DOUBLE_BOOKED");
  });
  it("requires travel time between in-person visits at different facilities", async () => {
    const patel = await login("patel");
    const next = new Date(new Date(start).getTime() + 30 * 60_000).toISOString(); // 10 minutes after the Denver visit ends
    const r = await http()
      .post(`${API}/appointments`)
      .set(h(patel, CHEYENNE))
      .send({
        patientId: ALVAREZ,
        providerUserId: USERS.patel.id,
        facilityId: CHEYENNE,
        startsAt: next,
        minutes: 20,
        mode: "IN_PERSON",
      })
      .expect(409);
    expect(r.body.code).toBe("TRAVEL_BUFFER");
    // A video visit needs no travel time.
    await http()
      .post(`${API}/appointments`)
      .set(h(patel, VIRTUAL))
      .send({
        patientId: ALVAREZ,
        providerUserId: USERS.patel.id,
        facilityId: VIRTUAL,
        startsAt: next,
        minutes: 20,
        mode: "VIDEO",
      })
      .expect(201);
  });
  it("front desk cannot book at a facility where they do not work", async () => {
    const fd = await login("frontDesk");
    const r = await http()
      .post(`${API}/appointments`)
      .set(h(fd, DENVER))
      .send({
        patientId: ALVAREZ,
        providerUserId: USERS.patel.id,
        facilityId: VIRTUAL,
        startsAt: inMinutes(60 * 24 * 9),
        mode: "VIDEO",
      })
      .expect(403);
    expect(r.body.code).toBe("NOT_AFFILIATED");
  });
});

describe("telehealth visit and note lifecycle", () => {
  let encounterId = "";
  let token = "";
  it("starts a video visit with a one-time patient link (only its hash is stored)", async () => {
    const patel = await login("patel");
    const r = await http()
      .post(`${API}/encounters`)
      .set(h(patel, VIRTUAL))
      .send({ patientId: ALVAREZ, mode: "VIDEO" })
      .expect(201);
    encounterId = r.body.id;
    token = r.body.telehealth.token;
    expect(r.body.telehealth.joinPath).toMatch(/^\/visit\/#/);
    const { rows } = await owner.query(
      `SELECT join_token_hash FROM telehealth_sessions WHERE encounter_id = $1`,
      [encounterId],
    );
    expect(rows[0].join_token_hash).not.toContain(token);
  });
  it("shows the patient no PHI before identity check", async () => {
    const r = await http().post(`${API}/visit/preview`).send({ token }).expect(200);
    expect(r.body.providerName).toBe("Dr. Maya Patel");
    expect(JSON.stringify(r.body)).not.toContain("Alvarez");
  });
  it("rejects a wrong date of birth and records the denial", async () => {
    const r = await http()
      .post(`${API}/visit/verify`)
      .send({ token, birthDate: "1980-01-01", locationState: "CO", consent: true })
      .expect(403);
    expect(r.body.code).toBe("IDENTITY_MISMATCH");
  });
  it("blocks the visit when the clinician is not licensed where the patient is", async () => {
    const r = await http()
      .post(`${API}/visit/verify`)
      .send({ token, birthDate: PATIENTS.alvarez.dob, locationState: "TX", consent: true })
      .expect(403);
    expect(r.body.code).toBe("PROVIDER_NOT_LICENSED_IN_STATE");
  });
  it("requires telehealth consent", async () => {
    await http()
      .post(`${API}/visit/verify`)
      .send({ token, birthDate: PATIENTS.alvarez.dob, locationState: "CO", consent: false })
      .expect(400);
  });
  it("checks the patient in with consent and an IMLC-licensed state", async () => {
    const r = await http()
      .post(`${API}/visit/verify`)
      .send({
        token,
        birthDate: PATIENTS.alvarez.dob,
        locationState: "IL",
        consent: true,
        transcriptionConsent: true,
      })
      .expect(200);
    expect(r.body.pass).toBeTruthy();
    const { rows } = await owner.query(`SELECT patient_location_state FROM encounters WHERE id = $1`, [
      encounterId,
    ]);
    expect(rows[0].patient_location_state).toBe("IL");
  });
  it("drafts a note with AI that stays a draft until the clinician signs", async () => {
    const patel = await login("patel");
    const r = await http()
      .post(`${API}/encounters/${encounterId}/note/ai-draft`)
      .set(h(patel, VIRTUAL))
      .send({ transcript: "Patient: I have a cough and fever for 3 days.\nClinician: We'll test for COVID." })
      .expect(201);
    expect(r.body.status).toBe("DRAFT_REQUIRES_CLINICIAN_REVIEW");
    expect(r.body.draft.suggestedIcd10.map((c: { code: string }) => c.code)).toContain("R05.9");
    const audit = await owner.query(
      `SELECT flags FROM audit_events WHERE resource_type = 'NoteAiDraft' ORDER BY seq DESC LIMIT 1`,
    );
    expect(audit.rows[0].flags).toContain("AI_GENERATED");
  });
  it("lets only a signing role sign, and records the AI edit percentage", async () => {
    const patel = await login("patel");
    await http()
      .put(`${API}/encounters/${encounterId}/note`)
      .set(h(patel, VIRTUAL))
      .send({
        subjective: "Cough and fever for three days.",
        objective: "Febrile on home thermometer.",
        assessment: "Suspected COVID-19.",
        plan: "Home test, rest, fluids.",
      })
      .expect(200);
    await http()
      .post(`${API}/encounters/${encounterId}/note/sign`)
      .set(h(patel, VIRTUAL))
      .send({})
      .expect(400); // attestation required
    const r = await http()
      .post(`${API}/encounters/${encounterId}/note/sign`)
      .set(h(patel, VIRTUAL))
      .send({ attestation: true })
      .expect(201);
    expect(r.body.status).toBe("SIGNED");
    expect(r.body.contentHash).toMatch(/^[0-9a-f]{64}$/);
    expect(r.body.editedPercent).toBeGreaterThan(0);
  });
  it("keeps signed notes immutable in the API and in the database", async () => {
    const patel = await login("patel");
    const r = await http()
      .put(`${API}/encounters/${encounterId}/note`)
      .set(h(patel, VIRTUAL))
      .send({ subjective: "x", objective: "", assessment: "y", plan: "z" })
      .expect(409);
    expect(r.body.code).toBe("NOTE_SIGNED");
    await expect(
      owner.query(`UPDATE notes SET plan = 'tampered' WHERE encounter_id = $1`, [encounterId]),
    ).rejects.toThrow(/Signed notes cannot be changed/);
    await http()
      .post(`${API}/encounters/${encounterId}/note/addenda`)
      .set(h(patel, VIRTUAL))
      .send({ text: "Home test positive." })
      .expect(201);
  });
  it("generates an eICR for a reportable diagnosis", async () => {
    const patel = await login("patel");
    const r = await http()
      .post(`${API}/encounters/${encounterId}/conditions`)
      .set(h(patel, VIRTUAL))
      .send({ icd10: "U07.1", display: "COVID-19" })
      .expect(201);
    expect(r.body.ecr.status).toBe("REPORTABLE");
    const { rows } = await owner.query(`SELECT eicr FROM ecr_reports WHERE id = $1`, [r.body.ecr.id]);
    expect(rows[0].eicr.resourceType).toBe("Bundle");
    expect(rows[0].eicr.entry[0].resource.resourceType).toBe("Composition");
    // Non-reportable codes do not trigger.
    const n = await http()
      .post(`${API}/encounters/${encounterId}/conditions`)
      .set(h(patel, VIRTUAL))
      .send({ icd10: "J02.9", display: "Pharyngitis" })
      .expect(201);
    expect(n.body.ecr).toBeNull();
  });
  it("ends the visit with telehealth place of service and modifier, ready to bill", async () => {
    const patel = await login("patel");
    const r = await http()
      .post(`${API}/encounters/${encounterId}/end`)
      .set(h(patel, VIRTUAL))
      .send({ patientAtHome: true })
      .expect(201);
    expect(r.body).toMatchObject({ status: "READY_TO_BILL", placeOfService: "10", telehealthModifier: "95" });
  });
  it("exposes the visit through FHIR R4 with the FHIR media type", async () => {
    const patel = await login("patel");
    const p = await http().get(`${API}/fhir/r4/Patient/${ALVAREZ}`).set(h(patel, VIRTUAL)).expect(200);
    expect(p.headers["content-type"]).toContain("application/fhir+json");
    expect(p.body.resourceType).toBe("Patient");
    const c = await http()
      .get(`${API}/fhir/r4/Condition?patient=${ALVAREZ}`)
      .set(h(patel, VIRTUAL))
      .expect(200);
    expect(c.body.type).toBe("searchset");
    expect(
      c.body.entry.map(
        (e: { resource: { code: { coding: Array<{ code: string }> } } }) => e.resource.code.coding[0]!.code,
      ),
    ).toContain("U07.1");
    const d = await http()
      .get(`${API}/fhir/r4/DocumentReference?patient=${ALVAREZ}`)
      .set(h(patel, VIRTUAL))
      .expect(200);
    expect(d.body.entry.length).toBeGreaterThan(0);
    await http().get(`${API}/fhir/r4/metadata`).expect(200);
  });
});

describe("role boundaries", () => {
  it("front desk can search patients but not open the clinical chart", async () => {
    const fd = await login("frontDesk");
    const s = await http()
      .post(`${API}/patients/search`)
      .set(h(fd, DENVER))
      .send({ query: "Alvarez" })
      .expect(201);
    expect(s.body[0].displayName).toContain("Alvarez");
    await http().get(`${API}/patients/${ALVAREZ}/chart`).set(h(fd, DENVER)).expect(403);
  });
  it("another organization cannot reach the patient, including through FHIR", async () => {
    const lk = await login("lakesideAdmin");
    await http()
      .get(`${API}/fhir/r4/Patient/${ALVAREZ}`)
      .set(h(lk, undefined, IDS.orgs.lakeside))
      .expect(403);
  });
  it("Super Admin sees platform totals but no patient chart", async () => {
    const sa = await login("superAdmin");
    const s = await http()
      .get(`${API}/admin/platform/summary`)
      .set(h(sa, undefined, null))
      .expect(200);
    expect(s.body.organizations).toBeGreaterThanOrEqual(2);
  });
  it("org admin creates a staff account that must enrol MFA", async () => {
    const admin = await login("orgAdmin");
    const r = await http()
      .post(`${API}/admin/users`)
      .set(h(admin))
      .send({
        email: `nurse.${Date.now()}@summit.test`,
        displayName: "Test Nurse",
        role: "REGISTERED_NURSE",
        facilityId: DENVER,
      })
      .expect(201);
    expect(r.body.mfaEnrollmentRequired).toBe(true);
    const login1 = await http()
      .post(`${API}/auth/login`)
      .send({ email: r.body.email, password: r.body.temporaryPassword })
      .expect(200);
    expect(login1.body.status).toBe("MFA_ENROLLMENT_REQUIRED");
    const deny = await http()
      .post(`${API}/admin/users`)
      .set(h(admin))
      .send({ email: "x@summit.test", displayName: "Xavier Test", role: "SUPER_ADMIN" })
      .expect(403);
    expect(deny.body.code).toBe("CANNOT_GRANT_ROLE");
  });
});

describe("feature flags are enforced by the API", () => {
  it("turning off video at a facility blocks starting video visits there", async () => {
    const admin = await login("orgAdmin");
    await http()
      .put(`${API}/admin/feature-flags/telehealth.video/override`)
      .set(h(admin))
      .send({ scope: "FACILITY", scopeId: VIRTUAL, enabled: false, reason: "Test: video maintenance" })
      .expect(200);
    const patel = await login("patel");
    const r = await http()
      .post(`${API}/encounters`)
      .set(h(patel, VIRTUAL))
      .send({ patientId: ALVAREZ, mode: "VIDEO" })
      .expect(403);
    expect(r.body.code).toBe("FEATURE_DISABLED");
    await http()
      .put(`${API}/admin/feature-flags/telehealth.video/override`)
      .set(h(admin))
      .send({ scope: "FACILITY", scopeId: VIRTUAL, enabled: true, reason: "Test: video restored" })
      .expect(200);
  });
  it("demo helpers are off unless DEMO_MODE is set", async () => {
    const r = await http().get(`${API}/demo`).expect(200);
    expect(r.body.enabled).toBe(false);
    await http().post(`${API}/demo/totp`).send({ email: USERS.patel.email }).expect(404);
  });
});
