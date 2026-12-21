/**
 * End-to-end tests of the Phase 1 request pipeline through HTTP: authentication + MFA, sessions,
 * lockout, tenant scoping, RBAC/ABAC, break-the-glass, compliance alerts and auditing.
 */
import type { INestApplication } from "@nestjs/common";
import type pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generateTotp } from "@caregrid/shared";
import { DEMO_PASSWORD, DEMO_TOTP_SECRET, IDS, PATIENTS, USERS } from "../../prisma/foundation-seed.js";
import { currentTotp, pgPool, resetTotpReplayGuard, seed, startApp } from "../support/harness.js";

let app: INestApplication;
let owner: pg.Pool;
const http = () => request(app.getHttpServer());
const API = "/api/v1";

type Persona = keyof typeof USERS;

async function loginAs(persona: Persona): Promise<string> {
  const user = USERS[persona];
  await resetTotpReplayGuard(user.id);
  const first = await http()
    .post(`${API}/auth/login`)
    .send({ email: user.email, password: DEMO_PASSWORD })
    .expect(200);
  expect(first.body.status).toBe("MFA_REQUIRED");
  const second = await http()
    .post(`${API}/auth/mfa/verify`)
    .send({ challengeToken: first.body.challengeToken, code: currentTotp(DEMO_TOTP_SECRET) })
    .expect(200);
  return second.body.accessToken as string;
}

function ctx(token: string, org?: string, facility?: string): Record<string, string> {
  const h: Record<string, string> = { authorization: `Bearer ${token}` };
  if (org) h["x-organization-id"] = org;
  if (facility) h["x-facility-id"] = facility;
  return h;
}

async function lastAudit(where = "true", params: unknown[] = []) {
  const { rows } = await owner.query(
    `SELECT * FROM audit_events WHERE ${where} ORDER BY seq DESC LIMIT 1`,
    params,
  );
  return rows[0];
}

const SUMMIT = IDS.orgs.summit;
const LAKESIDE = IDS.orgs.lakeside;
const DENVER = IDS.facilities.denver;

beforeAll(async () => {
  await seed();
  owner = pgPool("ownerUrl");
  app = await startApp();
});

afterAll(async () => {
  await app?.close();
  await owner?.end();
});

describe("health", () => {
  it("is public and checks the database", async () => {
    await http().get("/health/live").expect(200, { status: "ok" });
    const r = await http().get("/health/ready").expect(200);
    expect(r.body.checks.database).toBe("ok");
  });

  it("sends security headers and never caches", async () => {
    const r = await http().get("/health/live");
    expect(r.headers["strict-transport-security"]).toContain("max-age=");
    expect(r.headers["cache-control"]).toBe("no-store");
    expect(r.headers["x-powered-by"]).toBeUndefined();
    expect(r.headers["x-request-id"]).toBeTruthy();
  });
});

describe("authentication", () => {
  it("rejects unknown users and wrong passwords with the same generic error, and audits both", async () => {
    const a = await http()
      .post(`${API}/auth/login`)
      .send({ email: "nobody@summit.test", password: "whatever-123456" })
      .expect(401);
    const b = await http()
      .post(`${API}/auth/login`)
      .send({ email: USERS.biller.email, password: "wrong-password-1" })
      .expect(401);
    expect(a.body.message).toBe(b.body.message);
    expect(a.body.code).toBe("INVALID_CREDENTIALS");
    const ev = await lastAudit("action = 'LOGIN_FAILED' AND user_id = $1", [USERS.biller.id]);
    expect(ev.reason).toBe("BAD_PASSWORD");
    await owner.query("UPDATE users SET failed_login_count = 0 WHERE id = $1", [USERS.biller.id]);
  });

  it("requires a bearer token on protected routes", async () => {
    const r = await http().get(`${API}/auth/me`).expect(401);
    expect(r.body.code).toBe("AUTH_REQUIRED");
    await http().get(`${API}/auth/me`).set("authorization", "Bearer not-a-jwt").expect(401);
  });

  it("forces staff without MFA through TOTP enrolment, then issues a session and recovery codes", async () => {
    const login = await http()
      .post(`${API}/auth/login`)
      .send({ email: USERS.newHire.email, password: DEMO_PASSWORD })
      .expect(200);
    expect(login.body).toEqual({ status: "MFA_ENROLLMENT_REQUIRED", challengeToken: expect.any(String) });

    // The enrolment challenge cannot be used as a verification challenge.
    await http()
      .post(`${API}/auth/mfa/verify`)
      .send({ challengeToken: login.body.challengeToken, code: "123456" })
      .expect(401);

    const start = await http()
      .post(`${API}/auth/mfa/enroll/start`)
      .send({ challengeToken: login.body.challengeToken })
      .expect(200);
    expect(start.body.otpauthUri).toMatch(/^otpauth:\/\/totp\/CareGrid%20EHR%3A/);
    await http()
      .post(`${API}/auth/mfa/enroll/confirm`)
      .send({ challengeToken: login.body.challengeToken, code: "000000" })
      .expect(401);
    const done = await http()
      .post(`${API}/auth/mfa/enroll/confirm`)
      .send({ challengeToken: login.body.challengeToken, code: generateTotp(start.body.secret, Date.now()) })
      .expect(200);
    expect(done.body.accessToken).toBeTruthy();
    expect(done.body.recoveryCodes).toHaveLength(10);

    const { rows } = await owner.query(
      "SELECT secret_enc FROM mfa_factors WHERE user_id = $1 AND confirmed_at IS NOT NULL",
      [USERS.newHire.id],
    );
    expect(rows[0].secret_enc).toMatch(/^v1\./);
    expect(rows[0].secret_enc).not.toContain(start.body.secret);

    // Recovery code works exactly once.
    const again = await http()
      .post(`${API}/auth/login`)
      .send({ email: USERS.newHire.email, password: DEMO_PASSWORD })
      .expect(200);
    expect(again.body.status).toBe("MFA_REQUIRED");
    await http()
      .post(`${API}/auth/mfa/verify`)
      .send({ challengeToken: again.body.challengeToken, recoveryCode: done.body.recoveryCodes[0] })
      .expect(200);
    const third = await http()
      .post(`${API}/auth/login`)
      .send({ email: USERS.newHire.email, password: DEMO_PASSWORD })
      .expect(200);
    await http()
      .post(`${API}/auth/mfa/verify`)
      .send({ challengeToken: third.body.challengeToken, recoveryCode: done.body.recoveryCodes[0] })
      .expect(401);
    await owner.query("UPDATE users SET failed_login_count = 0 WHERE id = $1", [USERS.newHire.id]);
  });

  it("rejects a replayed TOTP code", async () => {
    await resetTotpReplayGuard(USERS.orgAdmin.id);
    const code = currentTotp(DEMO_TOTP_SECRET);
    const a = await http()
      .post(`${API}/auth/login`)
      .send({ email: USERS.orgAdmin.email, password: DEMO_PASSWORD });
    await http()
      .post(`${API}/auth/mfa/verify`)
      .send({ challengeToken: a.body.challengeToken, code })
      .expect(200);
    const b = await http()
      .post(`${API}/auth/login`)
      .send({ email: USERS.orgAdmin.email, password: DEMO_PASSWORD });
    const replay = await http()
      .post(`${API}/auth/mfa/verify`)
      .send({ challengeToken: b.body.challengeToken, code })
      .expect(401);
    expect(replay.body.code).toBe("INVALID_SECOND_FACTOR");
    await owner.query("UPDATE users SET failed_login_count = 0 WHERE id = $1", [USERS.orgAdmin.id]);
  });

  it("locks the account after 5 failures, revokes its sessions, and rejects even the right password", async () => {
    const token = await loginAs("lakesideAdmin");
    for (let i = 0; i < 5; i++) {
      await http()
        .post(`${API}/auth/login`)
        .send({ email: USERS.lakesideAdmin.email, password: `wrong-${i}-password` })
        .expect(401);
    }
    await http()
      .post(`${API}/auth/login`)
      .send({ email: USERS.lakesideAdmin.email, password: DEMO_PASSWORD })
      .expect(401);
    const locked = await lastAudit("action = 'ACCOUNT_LOCKED' AND user_id = $1", [USERS.lakesideAdmin.id]);
    expect(locked).toBeTruthy();
    const r = await http().get(`${API}/auth/me`).set(ctx(token)).expect(401);
    expect(r.body.code).toBe("SESSION_REVOKED");
    await owner.query("UPDATE users SET locked_until = NULL, failed_login_count = 0 WHERE id = $1", [
      USERS.lakesideAdmin.id,
    ]);
  });

  it("expires sessions after the staff idle timeout", async () => {
    const token = await loginAs("biller");
    await http().get(`${API}/auth/me`).set(ctx(token)).expect(200);
    await owner.query(
      "UPDATE sessions SET last_seen_at = now() - interval '16 minutes' WHERE user_id = $1 AND revoked_at IS NULL",
      [USERS.biller.id],
    );
    const r = await http().get(`${API}/auth/me`).set(ctx(token)).expect(401);
    expect(r.body.code).toBe("SESSION_IDLE_TIMEOUT");
  });

  it("applies a stricter per-facility idle timeout (Chicago: 10 minutes)", async () => {
    const token = await loginAs("okafor");
    await owner.query(
      "UPDATE sessions SET last_seen_at = now() - interval '11 minutes' WHERE user_id = $1 AND revoked_at IS NULL",
      [USERS.okafor.id],
    );
    const r = await http()
      .get(`${API}/patients/${PATIENTS.lakesidePt.id}`)
      .set(ctx(token, LAKESIDE, IDS.facilities.chicago))
      .expect(401);
    expect(r.body.code).toBe("SESSION_IDLE_TIMEOUT");
  });

  it("lists and revokes the user's own sessions, and logout ends the session", async () => {
    const t1 = await loginAs("frontDesk");
    const t2 = await loginAs("frontDesk");
    const list = await http().get(`${API}/auth/sessions`).set(ctx(t1)).expect(200);
    const other = list.body.find((s: { current: boolean }) => !s.current);
    expect(other).toBeTruthy();
    await http().post(`${API}/auth/sessions/${other.id}/revoke`).set(ctx(t1)).expect(200);
    await http().get(`${API}/auth/me`).set(ctx(t2)).expect(401);
    // Another user's session id is simply not found (RLS).
    const victim = await loginAs("biller");
    const victimSession = (
      await owner.query("SELECT id FROM sessions WHERE user_id = $1 AND revoked_at IS NULL LIMIT 1", [
        USERS.biller.id,
      ])
    ).rows[0].id;
    await http().post(`${API}/auth/sessions/${victimSession}/revoke`).set(ctx(t1)).expect(404);
    await http().get(`${API}/auth/me`).set(ctx(victim)).expect(200);
    await http().post(`${API}/auth/logout`).set(ctx(t1)).expect(200);
    await http().get(`${API}/auth/me`).set(ctx(t1)).expect(401);
  });

  it("refuses PHI in query strings", async () => {
    const token = await loginAs("frontDesk");
    const r = await http().get(`${API}/auth/me?lastName=Alvarez`).set(ctx(token)).expect(400);
    expect(r.body.code).toBe("PHI_IN_URL");
  });
});

describe("tenant scope", () => {
  it("auto-selects the only organization, and requires a choice for multi-org providers", async () => {
    const patel = await loginAs("patel");
    // Patel has facility-scoped roles at three facilities: a facility must be chosen.
    const r = await http().get(`${API}/patients/${PATIENTS.alvarez.id}`).set(ctx(patel, SUMMIT)).expect(400);
    expect(r.body.code).toBe("FACILITY_CONTEXT_REQUIRED");
    const okafor = await loginAs("okafor");
    const r2 = await http().get(`${API}/patients/${PATIENTS.lakesidePt.id}`).set(ctx(okafor)).expect(400);
    expect(r2.body.code).toBe("TENANT_CONTEXT_REQUIRED");
  });

  it("lets a multi-organization provider work in each organization, never across them", async () => {
    const okafor = await loginAs("okafor");
    await http()
      .get(`${API}/patients/${PATIENTS.lakesidePt.id}`)
      .set(ctx(okafor, LAKESIDE, IDS.facilities.chicago))
      .expect(200);
    // Same patient id while acting in Summit: invisible (RLS), reported as not found.
    const r = await http()
      .get(`${API}/patients/${PATIENTS.lakesidePt.id}`)
      .set(ctx(okafor, SUMMIT, IDS.facilities.boulder))
      .expect(404);
    expect(r.body.code).toBe("PATIENT_NOT_FOUND");
  });

  it("rejects organizations and facilities the user does not belong to", async () => {
    const patel = await loginAs("patel");
    expect(
      (await http().get(`${API}/patients/${PATIENTS.alvarez.id}`).set(ctx(patel, LAKESIDE)).expect(403)).body
        .code,
    ).toBe("NOT_A_MEMBER");
    expect(
      (
        await http()
          .get(`${API}/patients/${PATIENTS.alvarez.id}`)
          .set(ctx(patel, SUMMIT, IDS.facilities.boulder))
          .expect(403)
      ).body.code,
    ).toBe("NOT_AFFILIATED");
    expect(
      (
        await http()
          .get(`${API}/patients/${PATIENTS.alvarez.id}`)
          .set(ctx(patel, SUMMIT, IDS.facilities.chicago))
          .expect(403)
      ).body.code,
    ).toBe("FACILITY_NOT_IN_ORGANIZATION");
    expect(
      (await http().get(`${API}/patients/${PATIENTS.alvarez.id}`).set(ctx(patel, "not-a-uuid")).expect(400))
        .body.code,
    ).toBe("INVALID_CONTEXT_HEADER");
  });

  it("returns the facility switcher contexts", async () => {
    const okafor = await loginAs("okafor");
    const r = await http().get(`${API}/auth/me`).set(ctx(okafor)).expect(200);
    expect(r.body.contexts.map((c: { organizationName: string }) => c.organizationName).sort()).toEqual([
      "Lakeside Community Health",
      "Summit Health System",
    ]);
  });
});

describe("RBAC and ABAC", () => {
  it("front desk reads demographics but cannot open the clinical chart", async () => {
    const t = await loginAs("frontDesk");
    const p = await http()
      .get(`${API}/patients/${PATIENTS.edUnknown.id}`)
      .set(ctx(t, SUMMIT, DENVER))
      .expect(200);
    expect(p.body.mrn).toBe("SUM-100004");
    const check = await http()
      .get(`${API}/patients/${PATIENTS.edUnknown.id}/access?category=CLINICAL`)
      .set(ctx(t, SUMMIT, DENVER))
      .expect(200);
    expect(check.body).toEqual({ allowed: false, reason: "MISSING_PERMISSION", canBreakGlass: false });
  });

  it("billing cannot use routes outside its permissions, and the denial is audited", async () => {
    const t = await loginAs("biller");
    const r = await http()
      .post(`${API}/patients/${PATIENTS.alvarez.id}/care-relationships`)
      .set(ctx(t, SUMMIT))
      .send({})
      .expect(403);
    expect(r.body).toMatchObject({ code: "MISSING_PERMISSION", missing: ["care_team:manage"] });
    const ev = await lastAudit("user_id = $1 AND action = 'ACCESS_DENIED'", [USERS.biller.id]);
    expect(ev).toMatchObject({
      outcome: "DENIED",
      reason: "MISSING_PERMISSION",
      patient_id: PATIENTS.alvarez.id,
    });
  });

  it("clinicians see patients they have a care relationship with at an affiliated facility", async () => {
    const t = await loginAs("patel");
    const check = await http()
      .get(`${API}/patients/${PATIENTS.alvarez.id}/access`)
      .set(ctx(t, SUMMIT, DENVER))
      .expect(200);
    expect(check.body).toMatchObject({ allowed: true, basis: "CARE_RELATIONSHIP" });
    const ev = await lastAudit("user_id = $1 AND resource_type = 'PatientAccessCheck'", [USERS.patel.id]);
    expect(ev.patient_id).toBe(PATIENTS.alvarez.id);
  });

  it("an org admin can add a care relationship, which then grants access", async () => {
    const admin = await loginAs("orgAdmin");
    await http()
      .post(`${API}/patients/${PATIENTS.edUnknown.id}/care-relationships`)
      .set(ctx(admin, SUMMIT))
      .send({ userId: USERS.okafor.id, facilityId: IDS.facilities.boulder, kind: "REFERRAL" })
      .expect(201);
    const okafor = await loginAs("okafor");
    const check = await http()
      .get(`${API}/patients/${PATIENTS.edUnknown.id}/access`)
      .set(ctx(okafor, SUMMIT, IDS.facilities.boulder))
      .expect(200);
    expect(check.body.allowed).toBe(true);
  });

  it("every access to a VIP record is flagged and raises a compliance alert", async () => {
    const t = await loginAs("patel");
    await http()
      .get(`${API}/patients/${PATIENTS.vip.id}`)
      .set(ctx(t, SUMMIT, DENVER))
      .expect(200);
    const ev = await lastAudit("patient_id = $1 AND action = 'READ'", [PATIENTS.vip.id]);
    expect(ev.flags).toContain("FLAG_FOR_REVIEW");
    const alert = (
      await owner.query("SELECT * FROM compliance_alerts WHERE kind = 'VIP_ACCESS' AND patient_id = $1", [
        PATIENTS.vip.id,
      ])
    ).rows;
    expect(alert.length).toBeGreaterThan(0);
  });
});

describe("break-the-glass", () => {
  it("ED physician without a care relationship: denied, offered break-the-glass, then time-boxed access with an alert", async () => {
    const t = await loginAs("edDoc");
    const before = await http()
      .get(`${API}/patients/${PATIENTS.edUnknown.id}/access`)
      .set(ctx(t, SUMMIT, DENVER))
      .expect(200);
    expect(before.body).toEqual({ allowed: false, reason: "NO_CARE_RELATIONSHIP", canBreakGlass: true });

    const bad = await http()
      .post(`${API}/patients/${PATIENTS.edUnknown.id}/break-glass`)
      .set(ctx(t, SUMMIT, DENVER))
      .send({ reasonCode: "MEDICAL_EMERGENCY", justification: "short" })
      .expect(400);
    expect(bad.body.code).toBe("VALIDATION_FAILED");

    const bg = await http()
      .post(`${API}/patients/${PATIENTS.edUnknown.id}/break-glass`)
      .set(ctx(t, SUMMIT, DENVER))
      .send({
        reasonCode: "PATIENT_UNCONSCIOUS",
        justification: "Unresponsive patient in ED bay 4, need medication history",
      })
      .expect(201);
    const minutes = (new Date(bg.body.expiresAt).getTime() - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(58);
    expect(minutes).toBeLessThanOrEqual(60);

    const after = await http()
      .get(`${API}/patients/${PATIENTS.edUnknown.id}/access`)
      .set(ctx(t, SUMMIT, DENVER))
      .expect(200);
    expect(after.body).toMatchObject({
      allowed: true,
      basis: "BREAK_GLASS",
      obligations: ["BREAK_GLASS_ACCESS"],
    });

    const alert = (
      await owner.query(
        "SELECT * FROM compliance_alerts WHERE kind = 'BREAK_GLASS' AND break_glass_id = $1",
        [bg.body.id],
      )
    ).rows[0];
    expect(alert).toMatchObject({
      severity: "HIGH",
      user_id: USERS.edDoc.id,
      patient_id: PATIENTS.edUnknown.id,
    });
    const ev = await lastAudit("action = 'BREAK_GLASS' AND resource_id = $1", [bg.body.id]);
    expect(ev).toMatchObject({ reason: "PATIENT_UNCONSCIOUS", flags: ["BREAK_GLASS_ACCESS"] });

    // Ending it removes access immediately.
    await http()
      .post(`${API}/patients/${PATIENTS.edUnknown.id}/break-glass/end`)
      .set(ctx(t, SUMMIT, DENVER))
      .expect(201);
    const ended = await http()
      .get(`${API}/patients/${PATIENTS.edUnknown.id}/access`)
      .set(ctx(t, SUMMIT, DENVER))
      .expect(200);
    expect(ended.body.allowed).toBe(false);
  });

  it("break-the-glass access expires on its own", async () => {
    const t = await loginAs("edDoc");
    await http()
      .post(`${API}/patients/${PATIENTS.alvarez.id}/break-glass`)
      .set(ctx(t, SUMMIT, DENVER))
      .send({ reasonCode: "MEDICAL_EMERGENCY", justification: "Cardiac arrest in ED, need allergy list now" })
      .expect(201);
    await owner.query(
      "UPDATE break_glass_events SET expires_at = now() - interval '1 second' WHERE user_id = $1",
      [USERS.edDoc.id],
    );
    const r = await http()
      .get(`${API}/patients/${PATIENTS.alvarez.id}/access`)
      .set(ctx(t, SUMMIT, DENVER))
      .expect(200);
    expect(r.body.allowed).toBe(false);
  });

  it("is refused when the user already has access", async () => {
    const t = await loginAs("patel");
    const r = await http()
      .post(`${API}/patients/${PATIENTS.alvarez.id}/break-glass`)
      .set(ctx(t, SUMMIT, DENVER))
      .send({ reasonCode: "OTHER", justification: "Testing whether this is allowed at all" })
      .expect(403);
    expect(r.body.code).toBe("BREAK_GLASS_NOT_NEEDED");
  });
});

describe("Super Admin", () => {
  it("manages organizations at platform scope", async () => {
    const t = await loginAs("superAdmin");
    const r = await http().get(`${API}/admin/organizations`).set(ctx(t)).expect(200);
    // Other test files may onboard more organizations into the shared test database.
    expect(r.body.map((o: { name: string }) => o.name)).toEqual(
      expect.arrayContaining(["Lakeside Community Health", "Summit Health System"]),
    );
  });

  it("cannot see PHI by default, even inside an organization", async () => {
    const t = await loginAs("superAdmin");
    const r = await http().get(`${API}/patients/${PATIENTS.alvarez.id}`).set(ctx(t, SUMMIT)).expect(403);
    expect(r.body).toMatchObject({ code: "MISSING_PERMISSION" });
  });

  it("can reach PHI only through break-the-glass, which is flagged", async () => {
    const t = await loginAs("superAdmin");
    await http()
      .post(`${API}/patients/${PATIENTS.part2.id}/break-glass`)
      .set(ctx(t, SUMMIT))
      .send({ reasonCode: "OTHER", justification: "Investigating a data-integrity incident on this record" })
      .expect(201);
    await http().get(`${API}/patients/${PATIENTS.part2.id}`).set(ctx(t, SUMMIT)).expect(200);
    const ev = await lastAudit("user_id = $1 AND action = 'READ' AND patient_id = $2", [
      USERS.superAdmin.id,
      PATIENTS.part2.id,
    ]);
    expect(ev.flags).toEqual(
      expect.arrayContaining(["BREAK_GLASS_ACCESS", "PART2_REDISCLOSURE_NOTICE", "PLATFORM_ADMIN_IN_TENANT"]),
    );
  });
});

describe("compliance officer", () => {
  it("searches the audit log, sees who viewed a record, reviews alerts and verifies the chain", async () => {
    const t = await loginAs("compliance");
    const events = await http()
      .get(`${API}/audit/events?patientId=${PATIENTS.edUnknown.id}&limit=50`)
      .set(ctx(t, SUMMIT))
      .expect(200);
    expect(events.body.length).toBeGreaterThan(0);
    expect(events.body.every((e: { organizationId: string }) => e.organizationId === SUMMIT)).toBe(true);

    const flagged = await http().get(`${API}/audit/events?flagged=true`).set(ctx(t, SUMMIT)).expect(200);
    expect(flagged.body.every((e: { flags: string[] }) => e.flags.length > 0)).toBe(true);

    const report = await http()
      .get(`${API}/audit/patients/${PATIENTS.edUnknown.id}/access-report`)
      .set(ctx(t, SUMMIT))
      .expect(200);
    expect(report.body.map((r: { userId: string }) => r.userId)).toContain(USERS.edDoc.id);

    const alerts = await http().get(`${API}/compliance/alerts`).set(ctx(t, SUMMIT)).expect(200);
    const bg = alerts.body.find((a: { kind: string }) => a.kind === "BREAK_GLASS");
    expect(bg).toBeTruthy();
    await http().post(`${API}/compliance/alerts/${bg.id}/acknowledge`).set(ctx(t, SUMMIT)).expect(201);

    const verify = await http().get(`${API}/audit/verify`).set(ctx(t, SUMMIT)).expect(200);
    expect(verify.body.intact).toBe(true);

    // Reading the audit log is itself audited.
    const ev = await lastAudit("user_id = $1 AND resource_type = 'AuditEvent'", [USERS.compliance.id]);
    expect(ev.action).toBe("SEARCH");
  });

  it("clinicians cannot read the audit log", async () => {
    const t = await loginAs("patel");
    await http()
      .get(`${API}/audit/events`)
      .set(ctx(t, SUMMIT, DENVER))
      .expect(403);
  });
});

describe("logs and errors never leak PHI", () => {
  it("errors carry a code and request id, not input values", async () => {
    const t = await loginAs("frontDesk");
    const r = await http()
      .post(`${API}/patients/${PATIENTS.alvarez.id}/break-glass`)
      .set(ctx(t, SUMMIT, DENVER))
      .send({ reasonCode: "X", justification: "Elena Alvarez SSN 123-45-6789" })
      .expect(403);
    expect(JSON.stringify(r.body)).not.toMatch(/Alvarez|6789/);
    expect(r.body.requestId).toBeTruthy();
  });
});
