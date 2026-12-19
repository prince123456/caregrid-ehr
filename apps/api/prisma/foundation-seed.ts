/**
 * Phase 1 synthetic seed: organizations, facilities, staff personas, a handful of patients.
 * ALL DATA IS SYNTHETIC. Never put real patient data here.
 *
 * Shared by `pnpm db:seed` and the integration tests. Runs as the schema owner (outside RLS).
 * The full ~500-patient scenario seed arrives in Phase 11.
 */
import { FieldCipher, hashPassword, type PasswordHashParams } from "@caregrid/shared";
import type { PrismaClient } from "../src/generated/prisma/client.js";
import type { FacilityType, Role, SensitivityLabel } from "../src/generated/prisma/enums.js";

export const DEMO_PASSWORD = "Summit-Demo-Pass-2026";

/** Demo-only TOTP secrets so personas can sign in without scanning QR codes. Never reuse. */
export const DEMO_TOTP_SECRET = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";

const ORGS = {
  summit: {
    id: "0b6f4a8e-0000-4000-8000-000000000001",
    name: "Summit Health System",
    taxId: "84-0000001",
    planTier: "ENTERPRISE" as const,
  },
  lakeside: {
    id: "0b6f4a8e-0000-4000-8000-000000000002",
    name: "Lakeside Community Health",
    taxId: "36-0000002",
    planTier: "PROFESSIONAL" as const,
  },
};

type FacilitySeed = {
  id: string;
  org: keyof typeof ORGS;
  name: string;
  type: FacilityType;
  state: string;
  tz: string;
  pos: string;
  npi: string;
  idle?: number;
};
const FACILITIES = {
  denver: {
    id: "1f000000-0000-4000-8000-000000000001",
    org: "summit",
    name: "Denver Medical Center",
    type: "HOSPITAL",
    state: "CO",
    tz: "America/Denver",
    pos: "22",
    npi: "1000000001",
  },
  boulder: {
    id: "1f000000-0000-4000-8000-000000000002",
    org: "summit",
    name: "Boulder Family Clinic",
    type: "CLINIC",
    state: "CO",
    tz: "America/Denver",
    pos: "11",
    npi: "1000000002",
  },
  cheyenne: {
    id: "1f000000-0000-4000-8000-000000000003",
    org: "summit",
    name: "Cheyenne Specialty Clinic",
    type: "CLINIC",
    state: "WY",
    tz: "America/Denver",
    pos: "11",
    npi: "1000000003",
  },
  virtual: {
    id: "1f000000-0000-4000-8000-000000000004",
    org: "summit",
    name: "Summit Virtual Care",
    type: "VIRTUAL_CLINIC",
    state: "CO",
    tz: "America/Denver",
    pos: "02",
    npi: "1000000004",
  },
  chicago: {
    id: "1f000000-0000-4000-8000-000000000005",
    org: "lakeside",
    name: "Chicago Lakeside Hospital",
    type: "HOSPITAL",
    state: "IL",
    tz: "America/Chicago",
    pos: "22",
    npi: "1000000005",
    idle: 10,
  },
  evanston: {
    id: "1f000000-0000-4000-8000-000000000006",
    org: "lakeside",
    name: "Evanston Urgent Care",
    type: "URGENT_CARE",
    state: "IL",
    tz: "America/Chicago",
    pos: "20",
    npi: "1000000006",
  },
} satisfies Record<string, FacilitySeed>;

type Grant = { org: keyof typeof ORGS; facility?: keyof typeof FACILITIES; role: Role };
type UserSeed = {
  id: string;
  email: string;
  name: string;
  kind?: "STAFF" | "PATIENT";
  platformAdmin?: boolean;
  mfa?: boolean;
  grants: Grant[];
};

export const USERS = {
  superAdmin: {
    id: "2a000000-0000-4000-8000-000000000001",
    email: "superadmin@caregrid.test",
    name: "Platform Super Admin",
    platformAdmin: true,
    mfa: true,
    grants: [],
  },
  compliance: {
    id: "2a000000-0000-4000-8000-000000000002",
    email: "compliance@summit.test",
    name: "Riley Chen (Compliance)",
    mfa: true,
    grants: [{ org: "summit", role: "COMPLIANCE_OFFICER" }],
  },
  patel: {
    id: "2a000000-0000-4000-8000-000000000003",
    email: "maya.patel@summit.test",
    name: "Dr. Maya Patel",
    mfa: true,
    grants: [
      { org: "summit", facility: "denver", role: "PHYSICIAN" },
      { org: "summit", facility: "cheyenne", role: "PHYSICIAN" },
      { org: "summit", facility: "virtual", role: "PHYSICIAN" },
    ],
  },
  okafor: {
    id: "2a000000-0000-4000-8000-000000000004",
    email: "james.okafor@summit.test",
    name: "Dr. James Okafor",
    mfa: true,
    grants: [
      { org: "summit", facility: "boulder", role: "PHYSICIAN" },
      { org: "lakeside", facility: "chicago", role: "PHYSICIAN" },
    ],
  },
  kim: {
    id: "2a000000-0000-4000-8000-000000000005",
    email: "sarah.kim@summit.test",
    name: "Sarah Kim, NP",
    mfa: true,
    grants: [{ org: "summit", facility: "boulder", role: "BEHAVIORAL_HEALTH_CLINICIAN" }],
  },
  edDoc: {
    id: "2a000000-0000-4000-8000-000000000006",
    email: "ed.physician@summit.test",
    name: "Dr. Alex Rivera (ED)",
    mfa: true,
    grants: [{ org: "summit", facility: "denver", role: "PHYSICIAN" }],
  },
  frontDesk: {
    id: "2a000000-0000-4000-8000-000000000007",
    email: "frontdesk@summit.test",
    name: "Jordan Lee (Front Desk)",
    mfa: true,
    grants: [{ org: "summit", facility: "denver", role: "FRONT_DESK" }],
  },
  biller: {
    id: "2a000000-0000-4000-8000-000000000008",
    email: "billing@summit.test",
    name: "Casey Morgan (Billing)",
    mfa: true,
    grants: [{ org: "summit", role: "BILLING_SPECIALIST" }],
  },
  orgAdmin: {
    id: "2a000000-0000-4000-8000-000000000009",
    email: "admin@summit.test",
    name: "Taylor Brooks (Org Admin)",
    mfa: true,
    grants: [{ org: "summit", role: "ORG_ADMIN" }],
  },
  newHire: {
    id: "2a000000-0000-4000-8000-00000000000a",
    email: "new.nurse@summit.test",
    name: "Sam Patel, RN (no MFA yet)",
    mfa: false,
    grants: [{ org: "summit", facility: "denver", role: "REGISTERED_NURSE" }],
  },
  lakesideAdmin: {
    id: "2a000000-0000-4000-8000-00000000000b",
    email: "admin@lakeside.test",
    name: "Morgan Diaz (Lakeside Admin)",
    mfa: true,
    grants: [{ org: "lakeside", role: "ORG_ADMIN" }],
  },
} satisfies Record<string, UserSeed>;

type PatientSeed = {
  id: string;
  org: keyof typeof ORGS;
  mrn: string;
  given: string;
  family: string;
  dob: string;
  labels?: SensitivityLabel[];
  careTeam?: Array<[keyof typeof USERS, keyof typeof FACILITIES]>;
};
export const PATIENTS = {
  alvarez: {
    id: "3b000000-0000-4000-8000-000000000001",
    org: "summit",
    mrn: "SUM-100001",
    given: "Elena",
    family: "Alvarez",
    dob: "1979-03-14",
    careTeam: [["patel", "denver"]],
  },
  vip: {
    id: "3b000000-0000-4000-8000-000000000002",
    org: "summit",
    mrn: "SUM-100002",
    given: "Jordan",
    family: "Vance",
    dob: "1985-07-02",
    labels: ["VIP_RESTRICTED"],
    careTeam: [["patel", "denver"]],
  },
  part2: {
    id: "3b000000-0000-4000-8000-000000000003",
    org: "summit",
    mrn: "SUM-100003",
    given: "Marcus",
    family: "Hale",
    dob: "1990-11-21",
    labels: ["SUD_PART2"],
    careTeam: [["kim", "boulder"]],
  },
  edUnknown: {
    id: "3b000000-0000-4000-8000-000000000004",
    org: "summit",
    mrn: "SUM-100004",
    given: "Priya",
    family: "Natarajan",
    dob: "1962-01-30",
  },
  lakesidePt: {
    id: "3b000000-0000-4000-8000-000000000005",
    org: "lakeside",
    mrn: "LAK-200001",
    given: "Thomas",
    family: "Byrne",
    dob: "1958-05-09",
    careTeam: [["okafor", "chicago"]],
  },
} satisfies Record<string, PatientSeed>;

export const IDS = {
  orgs: Object.fromEntries(Object.entries(ORGS).map(([k, v]) => [k, v.id])) as Record<
    keyof typeof ORGS,
    string
  >,
  facilities: Object.fromEntries(Object.entries(FACILITIES).map(([k, v]) => [k, v.id])) as Record<
    keyof typeof FACILITIES,
    string
  >,
};

export async function seedFoundation(
  db: PrismaClient,
  cipher: FieldCipher,
  scrypt?: PasswordHashParams,
): Promise<void> {
  for (const o of Object.values(ORGS)) {
    await db.organization.upsert({
      where: { id: o.id },
      update: {},
      create: { ...o, baaOnFile: true, baaSignedAt: new Date("2026-01-01T00:00:00Z") },
    });
  }
  for (const f of Object.values(FACILITIES) as FacilitySeed[]) {
    await db.facility.upsert({
      where: { id: f.id },
      update: {},
      create: {
        id: f.id,
        organizationId: ORGS[f.org].id,
        name: f.name,
        type: f.type,
        state: f.state,
        timeZone: f.tz,
        placeOfServiceCode: f.pos,
        npi: f.npi,
        idleTimeoutMinutes: f.idle ?? null,
      },
    });
  }

  const passwordHash = await hashPassword(DEMO_PASSWORD, scrypt);
  for (const u of Object.values(USERS) as UserSeed[]) {
    await db.user.upsert({
      where: { id: u.id },
      update: {},
      create: {
        id: u.id,
        email: u.email,
        displayName: u.name,
        kind: u.kind ?? "STAFF",
        isPlatformAdmin: u.platformAdmin ?? false,
        passwordHash,
      },
    });
    if (u.mfa && (await db.mfaFactor.count({ where: { userId: u.id } })) === 0) {
      await db.mfaFactor.create({
        data: {
          userId: u.id,
          type: "TOTP",
          label: "Demo authenticator",
          confirmedAt: new Date(),
          secretEnc: await cipher.encrypt(DEMO_TOTP_SECRET, `user:${u.id}:totp`),
        },
      });
    }
    if ((await db.roleAssignment.count({ where: { userId: u.id } })) === 0) {
      for (const g of u.grants) {
        await db.roleAssignment.create({
          data: {
            userId: u.id,
            organizationId: ORGS[g.org].id,
            facilityId: g.facility ? FACILITIES[g.facility].id : null,
            role: g.role,
          },
        });
      }
    }
  }

  for (const p of Object.values(PATIENTS) as PatientSeed[]) {
    await db.patient.upsert({
      where: { id: p.id },
      update: {},
      create: {
        id: p.id,
        organizationId: ORGS[p.org].id,
        mrn: p.mrn,
        givenName: p.given,
        familyName: p.family,
        birthDate: new Date(`${p.dob}T00:00:00Z`),
        labels: p.labels ?? [],
      },
    });
    if ((await db.careRelationship.count({ where: { patientId: p.id } })) === 0) {
      for (const [user, facility] of p.careTeam ?? []) {
        await db.careRelationship.create({
          data: {
            organizationId: ORGS[p.org].id,
            facilityId: FACILITIES[facility].id,
            patientId: p.id,
            userId: USERS[user].id,
            kind: "PANEL",
          },
        });
      }
    }
  }
}
