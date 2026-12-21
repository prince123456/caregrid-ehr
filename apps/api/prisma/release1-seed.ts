// Release 1 demo data: licences, extra synthetic patients, today's schedule, one finished visit.
// Synthetic only. Never put real PHI here. Idempotent: safe to run on every deploy.
import { createHash } from "node:crypto";
import type { PrismaClient } from "../src/generated/prisma/client.js";
import { IDS, PATIENTS, USERS } from "./foundation-seed.js";

const SUMMIT = IDS.orgs.summit;

const EXTRA_PATIENTS = [
  {
    id: "3b000000-0000-4000-8000-000000000006",
    mrn: "SUM-100006",
    given: "Aisha",
    family: "Okonkwo",
    dob: "1994-08-19",
    sex: "female",
    state: "CO",
  },
  {
    id: "3b000000-0000-4000-8000-000000000007",
    mrn: "SUM-100007",
    given: "Daniel",
    family: "Kowalski",
    dob: "1971-02-05",
    sex: "male",
    state: "WY",
  },
  {
    id: "3b000000-0000-4000-8000-000000000008",
    mrn: "SUM-100008",
    given: "Grace",
    family: "Thompson",
    dob: "2001-12-11",
    sex: "female",
    state: "TX",
  },
  {
    id: "3b000000-0000-4000-8000-000000000009",
    mrn: "SUM-100009",
    given: "Luis",
    family: "Ortega",
    dob: "1966-06-27",
    sex: "male",
    state: "CO",
  },
];

const LICENSES: Array<{ user: keyof typeof USERS; state: string; kind: string; number: string }> = [
  { user: "patel", state: "CO", kind: "STATE", number: "DR.0061234" },
  { user: "patel", state: "WY", kind: "STATE", number: "WY-12877" },
  { user: "patel", state: "IL", kind: "IMLC", number: "IMLC-036-118" },
  { user: "okafor", state: "CO", kind: "STATE", number: "DR.0059911" },
  { user: "okafor", state: "IL", kind: "STATE", number: "036.155019" },
  { user: "kim", state: "CO", kind: "STATE", number: "APN.0991100" },
  { user: "kim", state: "WY", kind: "PSYPACT", number: "PSY-APIT-2290" },
  { user: "edDoc", state: "CO", kind: "STATE", number: "DR.0070001" },
];

const at = (minutesFromNow: number) => {
  const d = new Date(Date.now() + minutesFromNow * 60_000);
  d.setUTCSeconds(0, 0);
  d.setUTCMinutes(Math.ceil(d.getUTCMinutes() / 5) * 5);
  return d;
};

export async function seedRelease1(db: PrismaClient) {
  // Demographics used by eCR jurisdiction and the telehealth licensure check.
  const sexState: Record<string, { sex: string; state: string }> = {
    [PATIENTS.alvarez.id]: { sex: "female", state: "CO" },
    [PATIENTS.vip.id]: { sex: "male", state: "CO" },
    [PATIENTS.part2.id]: { sex: "male", state: "CO" },
    [PATIENTS.edUnknown.id]: { sex: "female", state: "CO" },
    [PATIENTS.lakesidePt.id]: { sex: "male", state: "IL" },
  };
  for (const [id, v] of Object.entries(sexState)) await db.patient.update({ where: { id }, data: v });

  for (const p of EXTRA_PATIENTS) {
    await db.patient.upsert({
      where: { id: p.id },
      update: {},
      create: {
        id: p.id,
        organizationId: SUMMIT,
        mrn: p.mrn,
        givenName: p.given,
        familyName: p.family,
        birthDate: new Date(`${p.dob}T00:00:00Z`),
        sex: p.sex,
        state: p.state,
      },
    });
  }

  if ((await db.providerLicense.count()) === 0) {
    for (const l of LICENSES) {
      await db.providerLicense.create({
        data: {
          userId: USERS[l.user].id,
          state: l.state,
          kind: l.kind,
          number: l.number,
          expiresAt: new Date("2028-12-31T00:00:00Z"),
        },
      });
    }
  }

  // A facility-level override shows flag inheritance: AI consent auto-fill piloted at Cheyenne only.
  if ((await db.featureFlagOverride.count({ where: { flagKey: "ai.consent_autofill" } })) === 0) {
    await db.featureFlagOverride.create({
      data: {
        flagKey: "ai.consent_autofill",
        scope: "FACILITY",
        scopeId: IDS.facilities.cheyenne,
        organizationId: SUMMIT,
        enabled: true,
        reason: "Pilot at Cheyenne",
        changedById: USERS.superAdmin.id,
      },
    });
  }

  // Today's schedule for Dr. Patel and Dr. Okafor, refreshed if it has run out.
  const upcoming = await db.appointment.count({
    where: { providerUserId: USERS.patel.id, startsAt: { gt: new Date() }, status: "BOOKED" },
  });
  if (upcoming < 2) {
    const book = async (
      patientId: string,
      user: keyof typeof USERS,
      facility: keyof typeof IDS.facilities,
      start: Date,
      mode: "IN_PERSON" | "VIDEO" | "AUDIO_ONLY",
      reason: string,
    ) => {
      const a = await db.appointment.create({
        data: {
          organizationId: SUMMIT,
          facilityId: IDS.facilities[facility],
          patientId,
          providerUserId: USERS[user].id,
          startsAt: start,
          endsAt: new Date(start.getTime() + 20 * 60_000),
          mode,
          reason,
          createdById: USERS.frontDesk.id,
        },
      });
      await db.careRelationship.create({
        data: {
          organizationId: SUMMIT,
          facilityId: IDS.facilities[facility],
          patientId,
          userId: USERS[user].id,
          kind: "APPOINTMENT",
          endsAt: new Date(start.getTime() + 30 * 86_400_000),
        },
      });
      return a;
    };
    await book(EXTRA_PATIENTS[0]!.id, "patel", "virtual", at(10), "VIDEO", "Sore throat and fever");
    await book(EXTRA_PATIENTS[1]!.id, "patel", "virtual", at(40), "AUDIO_ONLY", "Blood pressure follow-up");
    await book(EXTRA_PATIENTS[2]!.id, "patel", "virtual", at(70), "VIDEO", "Rash (patient travelling in TX)");
    await book(PATIENTS.alvarez.id, "patel", "denver", at(24 * 60), "IN_PERSON", "Annual physical");
    await book(EXTRA_PATIENTS[3]!.id, "okafor", "boulder", at(30), "IN_PERSON", "Cough for two weeks");
  }

  // One completed, signed visit so the chart, FHIR API and eCR have data on first login.
  const pastId = "4e000000-0000-4000-8000-000000000001";
  if (!(await db.encounter.findUnique({ where: { id: pastId } }))) {
    const started = new Date(Date.now() - 3 * 86_400_000);
    await db.encounter.create({
      data: {
        id: pastId,
        organizationId: SUMMIT,
        facilityId: IDS.facilities.virtual,
        patientId: PATIENTS.alvarez.id,
        providerUserId: USERS.patel.id,
        mode: "VIDEO",
        status: "READY_TO_BILL",
        startedAt: started,
        endedAt: new Date(started.getTime() + 18 * 60_000),
        placeOfService: "10",
        telehealthModifier: "95",
        patientLocationState: "CO",
      },
    });
    await db.observation.createMany({
      data: [
        {
          organizationId: SUMMIT,
          patientId: PATIENTS.alvarez.id,
          encounterId: pastId,
          loinc: "8480-6",
          display: "Systolic blood pressure",
          valueNumber: 148,
          unit: "mm[Hg]",
          effectiveAt: started,
          recordedById: USERS.patel.id,
        },
        {
          organizationId: SUMMIT,
          patientId: PATIENTS.alvarez.id,
          encounterId: pastId,
          loinc: "8462-4",
          display: "Diastolic blood pressure",
          valueNumber: 92,
          unit: "mm[Hg]",
          effectiveAt: started,
          recordedById: USERS.patel.id,
        },
        {
          organizationId: SUMMIT,
          patientId: PATIENTS.alvarez.id,
          encounterId: pastId,
          loinc: "8867-4",
          display: "Heart rate",
          valueNumber: 78,
          unit: "/min",
          effectiveAt: started,
          recordedById: USERS.patel.id,
        },
      ],
    });
    await db.condition.create({
      data: {
        organizationId: SUMMIT,
        patientId: PATIENTS.alvarez.id,
        encounterId: pastId,
        icd10: "I10",
        display: "Essential (primary) hypertension",
        recordedById: USERS.patel.id,
      },
    });
    const note = {
      subjective:
        "Home BP readings 140s/90s for 3 weeks. Occasional morning headache. No chest pain or vision change.",
      objective: "Video exam: well appearing, speaking full sentences. Home cuff BP 148/92, HR 78.",
      assessment: "Essential hypertension, newly diagnosed, uncontrolled.",
      plan: "Start lisinopril 10 mg daily. Low-sodium diet. Home BP log. BMP in 2 weeks. Video follow-up in 4 weeks.",
    };
    const hash = createHash("sha256")
      .update(`S:${note.subjective}\nO:${note.objective}\nA:${note.assessment}\nP:${note.plan}`)
      .digest("hex");
    await db.note.create({
      data: {
        organizationId: SUMMIT,
        encounterId: pastId,
        patientId: PATIENTS.alvarez.id,
        authorUserId: USERS.patel.id,
        status: "SIGNED",
        ...note,
        signedAt: new Date(started.getTime() + 20 * 60_000),
        signedById: USERS.patel.id,
        contentHash: hash,
      },
    });
  }
}
