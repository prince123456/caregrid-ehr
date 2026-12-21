// Clinical workflow: registration with full demographics, patient list filters, allergies and
// medications, vitals, structured note sections, sign-time completeness, and the printable record.
// Synthetic data only.
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { emptySections, VISIT_TEMPLATES } from "@caregrid/shared/clinical-note";
import { DEMO_PASSWORD, DEMO_TOTP_SECRET, IDS, PATIENTS, USERS } from "../../prisma/foundation-seed.js";
import { currentTotp, resetTotpReplayGuard, seed, startApp } from "../support/harness.js";

let app: INestApplication;
const http = () => request(app.getHttpServer());
const API = "/api/v1";
const SUMMIT = IDS.orgs.summit;
const DENVER = IDS.facilities.denver;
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
const h = (token: string, facility = DENVER) => ({
  authorization: `Bearer ${token}`,
  "x-organization-id": SUMMIT,
  "x-facility-id": facility,
});

beforeAll(async () => {
  await seed({ release1: true });
  app = await startApp();
});
afterAll(async () => {
  await app?.close();
});

describe("registration", () => {
  let id = "";
  it("front desk registers a patient with demographics, insurance and allergies", async () => {
    const t = await login("frontDesk");
    const res = await http()
      .post(`${API}/patients`)
      .set(h(t))
      .send({
        givenName: "Test",
        middleName: "Q",
        familyName: "Registrant",
        preferredName: "Tess",
        birthDate: "1988-04-02",
        sex: "female",
        phone: "(303) 555-0101",
        email: "test.registrant@example.com",
        addressLine1: "1 Demo Way",
        city: "Denver",
        state: "co",
        postalCode: "80202",
        emergencyName: "Pat Registrant",
        emergencyRelation: "Spouse",
        emergencyPhone: "(303) 555-0102",
        insurancePayer: "Demo Health PPO",
        insuranceMemberId: "DHP-1",
        pharmacy: "Demo Pharmacy",
        allergies: [{ substance: "Latex", reaction: "Rash" }],
      })
      .expect(201);
    id = res.body.id;
    expect(res.body.mrn).toMatch(/^MRN\d+/);
    const profile = await http().get(`${API}/patients/${id}/profile`).set(h(t)).expect(200);
    expect(profile.body).toMatchObject({
      preferredName: "Tess",
      state: "CO",
      emergencyRelation: "Spouse",
      insurancePayer: "Demo Health PPO",
    });
  });

  it("rejects a bad email and a missing name", async () => {
    const t = await login("frontDesk");
    await http()
      .post(`${API}/patients`)
      .set(h(t))
      .send({ givenName: "", familyName: "X", birthDate: "1990-01-01" })
      .expect(400);
    await http()
      .post(`${API}/patients`)
      .set(h(t))
      .send({ givenName: "A", familyName: "B", birthDate: "1990-01-01", email: "nope" })
      .expect(400);
  });

  it("front desk edits demographics; a clinician without insurance rights cannot change insurance", async () => {
    const t = await login("frontDesk");
    await http().patch(`${API}/patients/${id}`).set(h(t)).send({ phone: "(303) 555-0109" }).expect(200);
    const p = await http().get(`${API}/patients/${id}/profile`).set(h(t)).expect(200);
    expect(p.body.phone).toBe("(303) 555-0109");
    const doc = await login("patel");
    await http()
      .patch(`${API}/patients/${ALVAREZ}`)
      .set(h(doc))
      .send({ insurancePayer: "Other" })
      .expect(403);
  });

  it("search matches phone and the today/recent filters return arrays", async () => {
    const t = await login("frontDesk");
    const byPhone = await http()
      .post(`${API}/patients/search`)
      .set(h(t))
      .send({ query: "555-0109" })
      .expect(201);
    expect(byPhone.body.map((p: { id: string }) => p.id)).toContain(id);
    expect(byPhone.body[0]).toHaveProperty("lastVisitAt");
    for (const filter of ["today", "recent"]) {
      const r = await http().post(`${API}/patients/search`).set(h(t)).send({ query: "", filter }).expect(201);
      expect(Array.isArray(r.body)).toBe(true);
    }
  });
});

describe("visit with a structured note", () => {
  let enc = "";
  it("records allergies and medications on the chart", async () => {
    const t = await login("patel");
    await http()
      .post(`${API}/patients/${ALVAREZ}/allergies`)
      .set(h(t))
      .send({ substance: "Ibuprofen", reaction: "GI upset", severity: "mild" })
      .expect(201);
    const med = await http()
      .post(`${API}/patients/${ALVAREZ}/medications`)
      .set(h(t))
      .send({ name: "Cetirizine", dose: "10 mg", frequency: "daily" })
      .expect(201);
    await http()
      .patch(`${API}/patients/${ALVAREZ}/medications/${med.body.id}`)
      .set(h(t))
      .send({ status: "inactive" })
      .expect(200);
    const chart = await http().get(`${API}/patients/${ALVAREZ}/chart`).set(h(t)).expect(200);
    expect(chart.body.allergies.map((a: { substance: string }) => a.substance)).toEqual(
      expect.arrayContaining(["Penicillin", "Ibuprofen"]),
    );
    expect(chart.body.medications.find((m: { name: string }) => m.name === "Cetirizine").status).toBe(
      "inactive",
    );
  });

  it("starts a visit with a visit type and records vitals", async () => {
    const t = await login("patel");
    const res = await http()
      .post(`${API}/encounters`)
      .set(h(t))
      .send({ patientId: ALVAREZ, mode: "IN_PERSON", visitType: "ACUTE" })
      .expect(201);
    enc = res.body.id;
    const v = await http()
      .post(`${API}/encounters/${enc}/vitals`)
      .set(h(t))
      .send({ systolic: 132, diastolic: 84, heartRate: 88, temperature: 100.8, height: 65, weight: 150 })
      .expect(201);
    expect(v.body.recorded).toBe(6);
    await http().post(`${API}/encounters/${enc}/vitals`).set(h(t)).send({}).expect(400);
    await http().post(`${API}/encounters/${enc}/vitals`).set(h(t)).send({ spo2: 140 }).expect(400);
    const e = await http().get(`${API}/encounters/${enc}`).set(h(t)).expect(200);
    expect(e.body.visitType).toBe("ACUTE");
    expect(e.body.roomedAt).not.toBeNull();
    expect(e.body.notes[0].sections).toBeTruthy();
    expect(e.body.patient.allergies.length).toBeGreaterThan(0);
    await http().patch(`${API}/encounters/${enc}`).set(h(t)).send({ visitType: "FOLLOW_UP" }).expect(200);
  });

  it("refuses to sign an incomplete structured note and lists what is missing", async () => {
    const t = await login("patel");
    const s = VISIT_TEMPLATES.find((x) => x.key === "uri")!.apply(emptySections());
    await http()
      .put(`${API}/encounters/${enc}/note`)
      .set(h(t))
      .send({ sections: s, template: "uri" })
      .expect(200);
    const res = await http()
      .post(`${API}/encounters/${enc}/note/sign`)
      .set(h(t))
      .send({ attestation: true })
      .expect(400);
    expect(res.body.code ?? res.body.error?.code).toBe("NOTE_INCOMPLETE");
    expect(JSON.stringify(res.body)).toContain("History of present illness");
  });

  it("saves sections, renders S/O/A/P with vitals and signs", async () => {
    const t = await login("patel");
    const s = VISIT_TEMPLATES.find((x) => x.key === "uri")!.apply(emptySections());
    s.hpi.narrative = "Three days of sore throat and subjective fever.";
    s.hpi.onset = "3 days ago";
    s.assessment = "Acute pharyngitis, likely viral.";
    s.plan.narrative = "Supportive care.";
    s.medsReviewed = true;
    const saved = await http()
      .put(`${API}/encounters/${enc}/note`)
      .set(h(t))
      .send({ sections: s })
      .expect(200);
    expect(saved.body.subjective).toContain("Chief complaint: Sore throat and cough");
    expect(saved.body.objective).toContain("BP 132/84 mmHg");
    expect(saved.body.objective).toContain("BMI 25");
    await http().post(`${API}/encounters/${enc}/note/sign`).set(h(t)).send({ attestation: true }).expect(201);
    const e = await http().get(`${API}/encounters/${enc}`).set(h(t)).expect(200);
    expect(e.body.notes[0]).toMatchObject({ status: "SIGNED", template: "uri" });
    expect(e.body.notes[0].plan).toContain("Follow-up:");
    await http().put(`${API}/encounters/${enc}/note`).set(h(t)).send({ sections: s }).expect(409);
  });

  it("rejects malformed sections", async () => {
    const t = await login("patel");
    const res = await http()
      .post(`${API}/encounters`)
      .set(h(t))
      .send({ patientId: ALVAREZ, mode: "IN_PERSON" })
      .expect(201);
    await http()
      .put(`${API}/encounters/${res.body.id}/note`)
      .set(h(t))
      .send({ sections: { ros: { ent: { status: "maybe" } } } })
      .expect(400);
  });
});
