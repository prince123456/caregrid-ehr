/**
 * Release 1, part 2: the live visit over Socket.IO (join, waiting room, admit, WebRTC relay, chat,
 * consent-gated transcript, end), and the staff consoles (scheduling, admin users, platform
 * onboarding, feature flags, eCR, FHIR, demo helpers).
 */
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { INestApplication } from "@nestjs/common";
import { io, type Socket } from "socket.io-client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { attachRealtime } from "../../src/bootstrap.js";
import { DEMO_PASSWORD, DEMO_TOTP_SECRET, IDS, PATIENTS, USERS } from "../../prisma/foundation-seed.js";
import { currentTotp, resetTotpReplayGuard, seed, startApp } from "../support/harness.js";

let app: INestApplication;
let base = "";
const http = () => request(app.getHttpServer());
const API = "/api/v1";
const SUMMIT = IDS.orgs.summit;
const VIRTUAL = IDS.facilities.virtual;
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
const h = (token: string, facility?: string, org: string | null = SUMMIT) => ({
  authorization: `Bearer ${token}`,
  ...(org ? { "x-organization-id": org } : {}),
  ...(facility ? { "x-facility-id": facility } : {}),
});

const sockets: Socket[] = [];
function connect(): Promise<Socket> {
  const s = io(base, { path: "/rt", transports: ["websocket"], forceNew: true });
  sockets.push(s);
  return new Promise((resolve, reject) => {
    s.once("connect", () => resolve(s));
    s.once("connect_error", reject);
  });
}
const ack = <T = Record<string, unknown>>(s: Socket, ev: string, data?: unknown) =>
  new Promise<T>((resolve) => s.emit(ev, data, resolve));
const next = <T = Record<string, unknown>>(s: Socket, ev: string) =>
  new Promise<T>((resolve) => s.once(ev, resolve));

beforeAll(async () => {
  await seed({ release1: true });
  app = await startApp();
  attachRealtime(app);
  await app.listen(0, "127.0.0.1");
  base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
});
afterAll(async () => {
  sockets.forEach((s) => s.close());
  await app?.close();
});

describe("live video visit over the realtime channel", () => {
  let staffToken = "";
  let encounterId = "";
  let sessionId = "";
  let pass = "";
  let doc: Socket;
  let pt: Socket;

  beforeAll(async () => {
    staffToken = await login("patel");
    const enc = await http()
      .post(`${API}/encounters`)
      .set(h(staffToken, VIRTUAL))
      .send({ patientId: ALVAREZ, mode: "VIDEO", facilityId: VIRTUAL })
      .expect(201);
    encounterId = enc.body.id;
    sessionId = enc.body.telehealth.sessionId;
    const v = await http()
      .post(`${API}/visit/verify`)
      .send({
        token: enc.body.telehealth.token,
        birthDate: PATIENTS.alvarez.dob,
        locationState: "CO",
        consent: true,
        transcriptionConsent: true,
      })
      .expect(200);
    pass = v.body.pass;
  });

  it("rejects forged passes and staff without a valid session token", async () => {
    const s = await connect();
    expect((await ack(s, "join", { pass: pass.slice(0, -2) + "xx" })).ok).toBe(false);
    expect((await ack(s, "join", { token: "not-a-real-token", sessionId, organizationId: SUMMIT })).ok).toBe(
      false,
    );
    expect((await ack(s, "join", { nonsense: true })).ok).toBe(false);
  });

  it("does not let a clinician without access join the room", async () => {
    const s = await connect();
    const other = await login("edDoc");
    expect((await ack(s, "join", { token: other, sessionId, organizationId: SUMMIT })).ok).toBe(false);
  });

  it("puts the patient in the waiting room until the clinician admits them", async () => {
    doc = await connect();
    pt = await connect();
    const dj = await ack<{ ok: boolean; role: string; iceServers: unknown[] }>(doc, "join", {
      token: staffToken,
      sessionId,
      organizationId: SUMMIT,
    });
    expect(dj.ok).toBe(true);
    expect(dj.role).toBe("clinician");
    expect(dj.iceServers.length).toBeGreaterThan(0);

    const joined = next<{ role: string }>(doc, "peer-joined");
    const pj = await ack<{ ok: boolean; role: string; admitted: boolean }>(pt, "join", { pass });
    expect(pj).toMatchObject({ ok: true, role: "patient", admitted: false });
    expect((await joined).role).toBe("patient");

    const waiting = next<{ code: string }>(pt, "error-event");
    pt.emit("rtc", { type: "offer", data: { sdp: "early" } });
    expect((await waiting).code).toBe("WAITING");

    const patientCannotAdmit = next<{ code: string }>(pt, "error-event");
    pt.emit("admit");
    expect((await patientCannotAdmit).code).toBe("NOT_ALLOWED");

    const admitted = next(pt, "admitted");
    doc.emit("admit");
    await admitted;
  });

  it("relays WebRTC signalling and media state both ways after admission", async () => {
    const atPatient = next<{ from: string; type: string }>(pt, "rtc");
    doc.emit("rtc", { type: "offer", data: { sdp: "v=0" } });
    expect(await atPatient).toMatchObject({ from: "clinician", type: "offer" });

    const atDoctor = next<{ from: string; type: string }>(doc, "rtc");
    pt.emit("rtc", { type: "answer", data: { sdp: "v=0" } });
    expect(await atDoctor).toMatchObject({ from: "patient", type: "answer" });

    const media = next<{ from: string; video: boolean }>(doc, "media");
    pt.emit("media", { audio: true, video: false });
    expect(await media).toMatchObject({ from: "patient", video: false });
  });

  it("delivers chat with acknowledgements, read receipts and typing", async () => {
    const id = randomUUID();
    const incoming = next<{ id: string; body: string; senderRole: string }>(pt, "chat:new");
    const a = await ack<{ ok: boolean }>(doc, "chat:send", { id, body: "Hello, can you hear me?" });
    expect(a.ok).toBe(true);
    expect(await incoming).toMatchObject({ id, body: "Hello, can you hear me?" });
    // Re-sending the same message id is idempotent.
    expect((await ack<{ ok: boolean }>(doc, "chat:send", { id, body: "Hello, can you hear me?" })).ok).toBe(
      true,
    );

    const read = next<{ id: string; by: string }>(doc, "chat:read");
    pt.emit("chat:read", { id });
    expect(await read).toMatchObject({ id, by: "patient" });

    const typing = next<{ from: string }>(pt, "typing");
    doc.emit("typing");
    expect((await typing).from).toBe("clinician");

    expect((await ack<{ ok: boolean }>(doc, "chat:send", { id: "bad", body: "" })).ok).toBe(false);
  });

  it("stores the consented transcript and returns it to the clinician on rejoin", async () => {
    const seg = next<{ speaker: string; text: string }>(doc, "transcript");
    pt.emit("transcript", { text: "My blood pressure has been high", startMs: 0, endMs: 1500 });
    expect(await seg).toMatchObject({ speaker: "patient", text: "My blood pressure has been high" });

    const again = await connect();
    const rj = await ack<{ ok: boolean; history: unknown[]; transcript: unknown[]; peers: string[] }>(
      again,
      "join",
      { token: staffToken, sessionId, organizationId: SUMMIT },
    );
    expect(rj.ok).toBe(true);
    expect(rj.history.length).toBe(1);
    expect(rj.transcript.length).toBe(1);
    again.close();
  });

  it("ends the call for everyone and refuses to rejoin an ended visit", async () => {
    const left = next(doc, "peer-left");
    const lateSocket = await connect();
    await ack(lateSocket, "join", { pass });
    lateSocket.close();
    await left;

    const ended = next(pt, "ended");
    doc.emit("end");
    await ended;
    const s = await connect();
    expect(await ack(s, "join", { pass })).toMatchObject({ ok: false, code: "VISIT_ENDED" });

    const enc = await http().get(`${API}/encounters/${encounterId}`).set(h(staffToken, VIRTUAL)).expect(200);
    expect(enc.body.telehealthSession?.status ?? enc.body.session?.status).toBe("ENDED");
  });
});

describe("scheduling console", () => {
  it("lists providers, facilities and the day's appointments, and records arrival", async () => {
    const fd = await login("frontDesk");
    const providers = await http().get(`${API}/providers`).set(h(fd, DENVER)).expect(200);
    expect(providers.body.length).toBeGreaterThan(0);
    const facilities = await http().get(`${API}/facilities`).set(h(fd, DENVER)).expect(200);
    expect(facilities.body.length).toBeGreaterThan(0);

    const from = new Date(Date.now() - 86_400_000).toISOString();
    const to = new Date(Date.now() + 3 * 86_400_000).toISOString();
    const list = await http().get(`${API}/appointments`).query({ from, to }).set(h(fd, DENVER)).expect(200);
    const booked = (list.body as { id: string; status: string }[]).find((a) => a.status === "BOOKED");
    expect(booked).toBeDefined();
    const r = await http()
      .patch(`${API}/appointments/${booked!.id}`)
      .set(h(fd, DENVER))
      .send({ status: "ARRIVED" })
      .expect(200);
    expect(r.body.status).toBe("ARRIVED");
    await http()
      .patch(`${API}/appointments/${booked!.id}`)
      .set(h(fd, DENVER))
      .send({ status: "DONE" })
      .expect(400);
  });

  it("a physician sees only their own appointments with mine=true", async () => {
    const patel = await login("patel");
    const r = await http()
      .get(`${API}/appointments`)
      .query({ mine: "true" })
      .set(h(patel, VIRTUAL))
      .expect(200);
    for (const a of r.body as { providerUserId?: string; provider?: { id: string } }[])
      expect(a.providerUserId ?? a.provider?.id).toBe(USERS.patel.id);
  });
});

describe("admin console", () => {
  let userId = "";
  const email = `nurse.${randomUUID().slice(0, 8)}@summit.test`;

  it("org admin creates a user with a temporary password", async () => {
    const admin = await login("orgAdmin");
    const r = await http()
      .post(`${API}/admin/users`)
      .set(h(admin))
      .send({ email, displayName: "Robin Nurse", role: "REGISTERED_NURSE", facilityId: DENVER })
      .expect(201);
    userId = r.body.id;
    expect(r.body.temporaryPassword).toBeTruthy();
    await http()
      .post(`${API}/admin/users`)
      .set(h(admin))
      .send({ email, displayName: "Robin Nurse", role: "REGISTERED_NURSE", facilityId: DENVER })
      .expect(409);
    const list = await http().get(`${API}/admin/users`).set(h(admin)).expect(200);
    expect((list.body as { email: string }[]).some((u) => u.email === email)).toBe(true);
  });

  it("adds and revokes a role, and never grants Super Admin", async () => {
    const admin = await login("orgAdmin");
    const add = await http()
      .post(`${API}/admin/users/${userId}/roles`)
      .set(h(admin))
      .send({ role: "SCHEDULER", facilityId: DENVER })
      .expect(201);
    const assignmentId = add.body.id as string;
    await http()
      .post(`${API}/admin/users/${userId}/roles/${assignmentId}/revoke`)
      .set(h(admin))
      .expect((res) => expect([200, 201]).toContain(res.status));
    await http()
      .post(`${API}/admin/users/${userId}/roles`)
      .set(h(admin))
      .send({ role: "SUPER_ADMIN", facilityId: null })
      .expect(403);
  });

  it("clinicians cannot manage users", async () => {
    const patel = await login("patel");
    await http().get(`${API}/admin/users`).set(h(patel, DENVER)).expect(403);
  });

  it("super admin onboards a new organization with its first facility and admin", async () => {
    const sa = await login("superAdmin");
    const r = await http()
      .post(`${API}/admin/platform/organizations`)
      .set(h(sa, undefined, null))
      .send({
        name: "Prairie Family Medicine",
        taxId: "47-1234567",
        facility: { name: "Prairie Clinic", type: "CLINIC", state: "NE" },
        admin: { email: `admin.${randomUUID().slice(0, 8)}@prairie.test`, displayName: "Pat Prairie" },
      })
      .expect(201);
    expect(r.body.org.id).toBeTruthy();
    expect(r.body.adminTemporaryPassword).toBeTruthy();
    const summary = await http()
      .get(`${API}/admin/platform/summary`)
      .set(h(sa, undefined, null))
      .expect(200);
    expect(summary.body.organizations).toBeGreaterThanOrEqual(3);
    const admin = await login("orgAdmin");
    await http()
      .post(`${API}/admin/platform/organizations`)
      .set(h(admin))
      .send({
        name: "Nope Org",
        taxId: "47-7654321",
        facility: { name: "Nope", type: "CLINIC", state: "NE" },
        admin: { email: "nope@nope.test", displayName: "No Pe" },
      })
      .expect(403);
  });

  it("lists feature flags and only Super Admin can use the kill switch", async () => {
    const admin = await login("orgAdmin");
    const cat = await http().get(`${API}/admin/feature-flags`).set(h(admin)).expect(200);
    expect(JSON.stringify(cat.body)).toContain("telehealth.video");
    const mine = await http().get(`${API}/me/features`).set(h(admin)).expect(200);
    expect(mine.body).toBeTruthy();
    await http()
      .post(`${API}/admin/feature-flags/ai.ambient_scribe/kill`)
      .set(h(admin))
      .send({ killed: true, reason: "Org admin should not be able to do this" })
      .expect(403);
    const sa = await login("superAdmin");
    await http()
      .post(`${API}/admin/feature-flags/ai.ambient_scribe/kill`)
      .set(h(sa, undefined, null))
      .send({ killed: true, reason: "Incident drill" })
      .expect(200);
    await http()
      .post(`${API}/admin/feature-flags/ai.ambient_scribe/kill`)
      .set(h(sa, undefined, null))
      .send({ killed: false, reason: "Incident drill over" })
      .expect(200);
  });
});

describe("interoperability", () => {
  it("serves the FHIR capability statement and US Core resources for a patient", async () => {
    const meta = await http().get(`${API}/fhir/r4/metadata`).expect(200);
    expect(meta.body.resourceType).toBe("CapabilityStatement");
    const patel = await login("patel");
    const p = await http().get(`${API}/fhir/r4/Patient/${ALVAREZ}`).set(h(patel, DENVER)).expect(200);
    expect(p.headers["content-type"]).toContain("application/fhir+json");
    expect(p.body.resourceType).toBe("Patient");
    for (const type of ["Encounter", "Condition", "Observation", "DocumentReference"]) {
      const b = await http()
        .get(`${API}/fhir/r4/${type}`)
        .query({ patient: ALVAREZ })
        .set(h(patel, DENVER))
        .expect(200);
      expect(b.body.resourceType).toBe("Bundle");
    }
    const pr = await http()
      .get(`${API}/fhir/r4/Practitioner/${USERS.patel.id}`)
      .set(h(patel, DENVER))
      .expect(200);
    expect(pr.body.resourceType).toBe("Practitioner");
    const org = await http().get(`${API}/fhir/r4/Organization/${SUMMIT}`).set(h(patel, DENVER)).expect(200);
    expect(org.body.resourceType).toBe("Organization");
    await http().get(`${API}/fhir/r4/Encounter`).set(h(patel, DENVER)).expect(400);
  });

  it("compliance reads eCR reports with the eICR bundle; front desk cannot", async () => {
    // Create a reportable case first.
    const patel = await login("patel");
    const enc = await http()
      .post(`${API}/encounters`)
      .set(h(patel, VIRTUAL))
      .send({ patientId: ALVAREZ, mode: "VIDEO", facilityId: VIRTUAL })
      .expect(201);
    await http()
      .post(`${API}/encounters/${enc.body.id}/conditions`)
      .set(h(patel, VIRTUAL))
      .send({ icd10: "U07.1", display: "COVID-19" })
      .expect(201);

    const c = await login("compliance");
    const list = await http().get(`${API}/ecr`).set(h(c)).expect(200);
    expect(list.body.length).toBeGreaterThan(0);
    const one = await http().get(`${API}/ecr/${list.body[0].id}`).set(h(c)).expect(200);
    expect(JSON.stringify(one.body)).toContain("Bundle");
    const fd = await login("frontDesk");
    await http().get(`${API}/ecr`).set(h(fd, DENVER)).expect(403);
  });
});

describe("demo helpers", () => {
  it("expose the demo accounts and current code only when DEMO_MODE=true", async () => {
    const demo = await startApp({ DEMO_MODE: "true" });
    try {
      const r = await request(demo.getHttpServer()).get(`${API}/demo`).expect(200);
      expect(r.body.accounts.length).toBeGreaterThan(0);
      const code = await request(demo.getHttpServer())
        .post(`${API}/demo/totp`)
        .send({ email: USERS.patel.email })
        .expect((res) => expect([200, 201]).toContain(res.status));
      expect(code.body.code).toMatch(/^\d{6}$/);
      await request(demo.getHttpServer())
        .post(`${API}/demo/totp`)
        .send({ email: "someone@else.test" })
        .expect((res) => expect(res.status).toBeGreaterThanOrEqual(400));
    } finally {
      await demo.close();
    }
  });
});
