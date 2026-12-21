import { describe, expect, it } from "vitest";
import {
  buildEicr,
  operationOutcome,
  sandboxReportability,
  searchBundle,
  StaticTriggerCodes,
  toCondition,
  toDocumentReference,
  toEncounter,
  toLocation,
  toObservation,
  toOrganization,
  toPatient,
  toPractitioner,
} from "../src/index.js";

const patient = {
  id: "p1",
  mrn: "SUM-1",
  givenName: "Ana",
  familyName: "Diaz",
  birthDate: new Date("1980-02-03T00:00:00Z"),
  sex: "Female",
  preferredLanguage: "es",
  state: "CO",
};
const t0 = new Date("2026-12-21T15:00:00Z");

describe("US Core mapping", () => {
  it("maps Patient with MRN, gender, language and state", () => {
    const r = toPatient(patient);
    expect(r).toMatchObject({
      resourceType: "Patient",
      gender: "female",
      birthDate: "1980-02-03",
      address: [{ state: "CO" }],
    });
    expect(JSON.stringify(r)).toContain("us-core-patient");
    expect(toPatient({ ...patient, sex: null, state: null })).toMatchObject({ gender: "unknown" });
  });

  it("maps encounters as virtual or ambulatory", () => {
    const e = {
      id: "e1",
      patientId: "p1",
      providerUserId: "u1",
      facilityId: "f1",
      mode: "VIDEO" as const,
      status: "OPEN" as const,
      startedAt: t0,
      endedAt: null,
    };
    expect(toEncounter(e)).toMatchObject({ status: "in-progress", class: { code: "VR" } });
    expect(toEncounter({ ...e, mode: "IN_PERSON", endedAt: t0 })).toMatchObject({
      status: "finished",
      class: { code: "AMB" },
    });
  });

  it("maps conditions, observations and notes", () => {
    expect(
      toCondition({
        id: "c1",
        patientId: "p1",
        encounterId: "e1",
        icd10: "I10",
        snomed: "38341003",
        display: "Hypertension",
        clinicalStatus: "active",
        onsetDate: t0,
        createdAt: t0,
      }),
    ).toMatchObject({
      code: { coding: [{ code: "I10" }, { code: "38341003" }] },
      encounter: { reference: "Encounter/e1" },
    });
    expect(
      toCondition({
        id: "c1",
        patientId: "p1",
        encounterId: null,
        icd10: "I10",
        snomed: null,
        display: "x",
        clinicalStatus: "active",
        onsetDate: null,
        createdAt: t0,
      }),
    ).not.toHaveProperty("encounter");
    expect(
      toObservation({
        id: "o1",
        patientId: "p1",
        encounterId: null,
        category: "vital-signs",
        loinc: "8867-4",
        display: "Heart rate",
        valueNumber: 72,
        valueText: null,
        unit: "/min",
        effectiveAt: t0,
      }),
    ).toMatchObject({ valueQuantity: { value: 72 } });
    expect(
      toObservation({
        id: "o2",
        patientId: "p1",
        encounterId: "e1",
        category: "laboratory",
        loinc: "1",
        display: "x",
        valueNumber: null,
        valueText: "positive",
        unit: null,
        effectiveAt: t0,
      }),
    ).toMatchObject({ valueString: "positive" });
    const doc = toDocumentReference({
      id: "n1",
      patientId: "p1",
      encounterId: "e1",
      authorUserId: "u1",
      signedAt: t0,
      subjective: "S",
      objective: "O",
      assessment: "A",
      plan: "P",
      contentHash: "ab".repeat(32),
    });
    const content = (doc.content as Array<{ attachment: { data: string } }>)[0]!.attachment.data;
    expect(Buffer.from(content, "base64").toString()).toContain("ASSESSMENT\nA");
  });

  it("maps directory resources and bundles", () => {
    expect(toPractitioner({ id: "u1", displayName: "Dr X", npi: "1234567890" })).toMatchObject({
      identifier: [{ value: "1234567890" }],
    });
    expect(toPractitioner({ id: "u1", displayName: "Dr X" })).toMatchObject({ identifier: [] });
    expect(toOrganization({ id: "o1", name: "Org" })).toMatchObject({ name: "Org" });
    expect(toOrganization({ id: "o1", name: "Org", npi: "1" })).toMatchObject({
      identifier: [{ value: "1" }],
    });
    expect(toLocation({ id: "f1", name: "F", state: "CO", organizationId: "o1" })).toMatchObject({
      managingOrganization: { reference: "Organization/o1" },
    });
    expect(searchBundle([toPatient(patient)], "x")).toMatchObject({ type: "searchset", total: 1 });
    expect(operationOutcome("not-found", "nope")).toMatchObject({ issue: [{ code: "not-found" }] });
  });
});

describe("eCR", () => {
  const codes = new StaticTriggerCodes();
  it("matches trigger codes case-insensitively and ignores non-reportable codes", () => {
    expect(codes.match(" b05.9 ", "ICD-10-CM")?.condition).toBe("Measles");
    expect(codes.match("I10", "ICD-10-CM")).toBeNull();
  });

  it("builds an eICR document bundle with the Composition first", () => {
    const trigger = codes.match("B05.9", "ICD-10-CM")!;
    const b = buildEicr({
      reportId: "r1",
      patient,
      encounter: { id: "e1", startedAt: t0, mode: "VIDEO", facilityId: "f1" },
      facility: { id: "f1", name: "Clinic", state: "CO", npi: "1000000001" },
      organization: { id: "o1", name: "Org" },
      provider: { id: "u1", displayName: "Dr" },
      trigger,
      conditionId: "c1",
      now: t0,
    });
    expect(b).toMatchObject({ resourceType: "Bundle", type: "document" });
    const entries = b.entry as Array<{ resource: { resourceType: string } }>;
    expect(entries[0]!.resource.resourceType).toBe("Composition");
    expect(entries.map((e) => e.resource.resourceType)).toEqual(
      expect.arrayContaining([
        "Patient",
        "Encounter",
        "Condition",
        "Practitioner",
        "Organization",
        "Location",
      ]),
    );
    expect(JSON.stringify(b)).toContain("55751-2");
  });

  it("returns a reportability response per jurisdiction rule table", () => {
    const measles = codes.match("B05.9", "ICD-10-CM")!;
    expect(sandboxReportability(measles, "CO")).toMatchObject({
      determination: "REPORTABLE",
      timeframe: "Immediately (within 24 hours)",
    });
    const chlamydia = codes.match("A56.2", "ICD-10-CM")!;
    expect(sandboxReportability(chlamydia, "CO").timeframe).toBe("Within 3 business days");
    expect(sandboxReportability(chlamydia, "WY", { WY: ["Chlamydia"] })).toMatchObject({
      determination: "NOT_REPORTABLE",
      timeframe: null,
    });
  });
});
