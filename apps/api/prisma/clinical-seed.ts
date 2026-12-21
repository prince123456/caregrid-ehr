// Clinical workflow demo data: full demographics, insurance, allergies and home medications for the
// synthetic demo patients. Synthetic only (555-01xx phone numbers, example.com emails). Idempotent:
// demographics fill only empty fields; allergies and medications are added only when a patient has none.
import type { PrismaClient } from "../src/generated/prisma/client.js";
import { IDS, PATIENTS } from "./foundation-seed.js";

interface Demo {
  id: string;
  org: "summit" | "lakeside";
  demo: Record<string, string>;
  allergies: Array<{ substance: string; reaction?: string; severity?: string }>;
  meds: Array<{ name: string; dose?: string; route?: string; frequency?: string }>;
}

const city = (line1: string, c: string, st: string, zip: string) => ({
  addressLine1: line1,
  city: c,
  state: st,
  postalCode: zip,
});

const DEMO: Demo[] = [
  {
    id: PATIENTS.alvarez.id,
    org: "summit",
    demo: {
      phone: "(303) 555-0141",
      email: "elena.alvarez@example.com",
      ...city("1420 Larimer St", "Denver", "CO", "80202"),
      maritalStatus: "Married",
      preferredLanguage: "es",
      race: "White",
      ethnicity: "Hispanic or Latino",
      emergencyName: "Mateo Alvarez",
      emergencyRelation: "Spouse",
      emergencyPhone: "(303) 555-0142",
      pharmacy: "Demo Pharmacy, 16th St, Denver",
      insurancePayer: "Demo Health PPO",
      insuranceMemberId: "DHP-448120931",
      insuranceGroup: "GRP-20417",
    },
    allergies: [{ substance: "Penicillin", reaction: "Hives", severity: "moderate" }],
    meds: [
      { name: "Lisinopril", dose: "10 mg", route: "oral", frequency: "once daily" },
      { name: "Atorvastatin", dose: "20 mg", route: "oral", frequency: "at bedtime" },
    ],
  },
  {
    id: PATIENTS.vip.id,
    org: "summit",
    demo: {
      phone: "(303) 555-0150",
      ...city("88 Cherry Creek Dr", "Denver", "CO", "80206"),
      pharmacy: "Demo Pharmacy, Cherry Creek",
    },
    allergies: [{ substance: "No known drug allergies", severity: "mild" }],
    meds: [],
  },
  {
    id: PATIENTS.part2.id,
    org: "summit",
    demo: {
      phone: "(720) 555-0163",
      ...city("2100 Pearl St", "Boulder", "CO", "80302"),
      insurancePayer: "Demo Medicaid",
    },
    allergies: [{ substance: "Sulfa drugs", reaction: "Rash", severity: "mild" }],
    meds: [
      { name: "Buprenorphine-naloxone", dose: "8 mg-2 mg", route: "sublingual", frequency: "once daily" },
    ],
  },
  {
    id: PATIENTS.edUnknown.id,
    org: "summit",
    demo: {
      phone: "(303) 555-0177",
      ...city("510 Colfax Ave", "Denver", "CO", "80204"),
      insurancePayer: "Demo Medicare Advantage",
    },
    allergies: [{ substance: "Codeine", reaction: "Nausea and vomiting", severity: "moderate" }],
    meds: [
      { name: "Metformin", dose: "1000 mg", route: "oral", frequency: "twice daily" },
      { name: "Amlodipine", dose: "5 mg", route: "oral", frequency: "once daily" },
    ],
  },
  {
    id: PATIENTS.lakesidePt.id,
    org: "lakeside",
    demo: {
      phone: "(312) 555-0188",
      ...city("400 N Michigan Ave", "Chicago", "IL", "60611"),
      insurancePayer: "Demo Medicare",
    },
    allergies: [{ substance: "No known drug allergies", severity: "mild" }],
    meds: [{ name: "Levothyroxine", dose: "75 mcg", route: "oral", frequency: "once daily" }],
  },
  {
    id: "3b000000-0000-4000-8000-000000000006",
    org: "summit",
    demo: {
      phone: "(303) 555-0119",
      email: "aisha.o@example.com",
      ...city("3300 Tejon St", "Denver", "CO", "80211"),
      maritalStatus: "Single",
      insurancePayer: "Demo Health HMO",
      insuranceMemberId: "DHH-77120045",
      pharmacy: "Demo Pharmacy, Highland",
    },
    allergies: [{ substance: "No known drug allergies", severity: "mild" }],
    meds: [
      {
        name: "Albuterol HFA",
        dose: "90 mcg, 2 puffs",
        route: "inhaled",
        frequency: "every 4-6 hours as needed",
      },
    ],
  },
  {
    id: "3b000000-0000-4000-8000-000000000007",
    org: "summit",
    demo: {
      phone: "(307) 555-0124",
      ...city("1700 Capitol Ave", "Cheyenne", "WY", "82001"),
      insurancePayer: "Demo Health PPO",
    },
    allergies: [{ substance: "Shellfish", reaction: "Throat swelling", severity: "severe" }],
    meds: [{ name: "Omeprazole", dose: "20 mg", route: "oral", frequency: "once daily" }],
  },
  {
    id: "3b000000-0000-4000-8000-000000000008",
    org: "summit",
    demo: {
      phone: "(512) 555-0132",
      email: "grace.t@example.com",
      ...city("901 Congress Ave", "Austin", "TX", "78701"),
    },
    allergies: [],
    meds: [],
  },
  {
    id: "3b000000-0000-4000-8000-000000000009",
    org: "summit",
    demo: {
      phone: "(303) 555-0195",
      ...city("75 Federal Blvd", "Denver", "CO", "80219"),
      insurancePayer: "Demo Medicare",
    },
    allergies: [{ substance: "Aspirin", reaction: "Wheezing", severity: "moderate" }],
    meds: [{ name: "Tamsulosin", dose: "0.4 mg", route: "oral", frequency: "once daily" }],
  },
];

export async function seedClinicalWorkflow(db: PrismaClient) {
  for (const p of DEMO) {
    const row = await db.patient.findUnique({ where: { id: p.id } });
    if (!row) continue;
    const fill: Record<string, string> = {};
    for (const [k, v] of Object.entries(p.demo)) {
      const cur = (row as Record<string, unknown>)[k];
      if (cur === null || cur === undefined || cur === "" || (k === "preferredLanguage" && cur === "en"))
        fill[k] = v;
    }
    if (Object.keys(fill).length > 0) await db.patient.update({ where: { id: p.id }, data: fill });
    const organizationId = IDS.orgs[p.org];
    if (p.allergies.length > 0 && (await db.patientAllergy.count({ where: { patientId: p.id } })) === 0)
      await db.patientAllergy.createMany({
        data: p.allergies.map((a) => ({ organizationId, patientId: p.id, ...a })),
      });
    if (p.meds.length > 0 && (await db.patientMedication.count({ where: { patientId: p.id } })) === 0)
      await db.patientMedication.createMany({
        data: p.meds.map((m) => ({ organizationId, patientId: p.id, ...m })),
      });
  }
}
