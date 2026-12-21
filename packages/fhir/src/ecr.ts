/**
 * Electronic case reporting (eCR), following the HL7 FHIR eCR IG shape:
 *   1. Trigger: a diagnosis/lab code matches the Reportable Conditions Trigger Codes (RCTC) value set.
 *   2. eICR: an electronic Initial Case Report is built as a FHIR document Bundle.
 *   3. Routing: sent to the public-health platform (APHL AIMS in production) via an adapter.
 *   4. RR: a Reportability Response comes back (from RCKMS rules in production).
 *
 * RCTC is maintained by CSTE/APHL and versioned; `RCTC_SUBSET` is a representative subset for
 * development. Production loads the full value set through `TriggerCodeSource`.
 */
import { SYS, type Json, type PatientRow } from "./resources.js";

export interface TriggerCode {
  code: string;
  system: "ICD-10-CM" | "SNOMED" | "LOINC";
  display: string;
  condition: string;
}

export const RCTC_SUBSET: readonly TriggerCode[] = [
  { code: "B05.9", system: "ICD-10-CM", display: "Measles without complication", condition: "Measles" },
  { code: "U07.1", system: "ICD-10-CM", display: "COVID-19", condition: "COVID-19" },
  { code: "A15.0", system: "ICD-10-CM", display: "Tuberculosis of lung", condition: "Tuberculosis" },
  {
    code: "A37.90",
    system: "ICD-10-CM",
    display: "Whooping cough, unspecified species without pneumonia",
    condition: "Pertussis",
  },
  {
    code: "A39.0",
    system: "ICD-10-CM",
    display: "Meningococcal meningitis",
    condition: "Meningococcal disease",
  },
  { code: "A53.9", system: "ICD-10-CM", display: "Syphilis, unspecified", condition: "Syphilis" },
  {
    code: "A54.9",
    system: "ICD-10-CM",
    display: "Gonococcal infection, unspecified",
    condition: "Gonorrhea",
  },
  {
    code: "A56.2",
    system: "ICD-10-CM",
    display: "Chlamydial infection of genitourinary tract, unspecified",
    condition: "Chlamydia",
  },
  {
    code: "B16.9",
    system: "ICD-10-CM",
    display: "Acute hepatitis B without delta-agent and without hepatic coma",
    condition: "Hepatitis B, acute",
  },
  {
    code: "B17.10",
    system: "ICD-10-CM",
    display: "Acute hepatitis C without hepatic coma",
    condition: "Hepatitis C, acute",
  },
  { code: "A01.00", system: "ICD-10-CM", display: "Typhoid fever, unspecified", condition: "Typhoid fever" },
  { code: "A82.9", system: "ICD-10-CM", display: "Rabies, unspecified", condition: "Rabies" },
  { code: "B01.9", system: "ICD-10-CM", display: "Varicella without complication", condition: "Varicella" },
  {
    code: "A04.71",
    system: "ICD-10-CM",
    display: "Enterocolitis due to Clostridium difficile, recurrent",
    condition: "C. difficile",
  },
  {
    code: "B20",
    system: "ICD-10-CM",
    display: "Human immunodeficiency virus [HIV] disease",
    condition: "HIV",
  },
];

export interface TriggerCodeSource {
  match(code: string, system: TriggerCode["system"]): TriggerCode | null;
}

export class StaticTriggerCodes implements TriggerCodeSource {
  private readonly index: Map<string, TriggerCode>;
  constructor(codes: readonly TriggerCode[] = RCTC_SUBSET) {
    this.index = new Map(codes.map((c) => [`${c.system}|${c.code.toUpperCase()}`, c]));
  }
  match(code: string, system: TriggerCode["system"]): TriggerCode | null {
    return this.index.get(`${system}|${code.trim().toUpperCase()}`) ?? null;
  }
}

export interface EicrInput {
  reportId: string;
  patient: PatientRow;
  encounter: { id: string; startedAt: Date; mode: string; facilityId: string };
  facility: { id: string; name: string; state: string; npi: string | null };
  organization: { id: string; name: string };
  provider: { id: string; displayName: string };
  trigger: TriggerCode;
  conditionId: string;
  now: Date;
}

/** Builds an eICR document Bundle (Composition first), shaped after the eCR FHIR IG. */
export function buildEicr(i: EicrInput): Json {
  const ref = (type: string, id: string) => `${type}/${id}`;
  const composition = {
    resourceType: "Composition",
    id: i.reportId,
    meta: { profile: ["http://hl7.org/fhir/us/ecr/StructureDefinition/eicr-composition"] },
    status: "final",
    type: { coding: [{ system: SYS.loinc, code: "55751-2", display: "Public Health Case Report" }] },
    subject: { reference: ref("Patient", i.patient.id) },
    encounter: { reference: ref("Encounter", i.encounter.id) },
    date: i.now.toISOString(),
    author: [{ reference: ref("Practitioner", i.provider.id) }],
    title: "Initial Public Health Case Report - eICR",
    custodian: { reference: ref("Organization", i.organization.id) },
    section: [
      {
        title: "Reason for Visit / Problems",
        code: { coding: [{ system: SYS.loinc, code: "11450-4", display: "Problem list" }] },
        entry: [{ reference: ref("Condition", i.conditionId) }],
      },
    ],
  };
  const entries: Json[] = [
    composition,
    {
      resourceType: "Patient",
      id: i.patient.id,
      identifier: [{ system: SYS.mrn, value: i.patient.mrn }],
      name: [{ family: i.patient.familyName, given: [i.patient.givenName] }],
      birthDate: i.patient.birthDate.toISOString().slice(0, 10),
      gender: (i.patient.sex ?? "unknown").toLowerCase(),
      ...(i.patient.state ? { address: [{ state: i.patient.state, country: "US" }] } : {}),
    },
    {
      resourceType: "Encounter",
      id: i.encounter.id,
      status: "in-progress",
      class: { system: SYS.v3ActCode, code: i.encounter.mode === "IN_PERSON" ? "AMB" : "VR" },
      period: { start: i.encounter.startedAt.toISOString() },
      subject: { reference: ref("Patient", i.patient.id) },
      location: [{ location: { reference: ref("Location", i.facility.id) } }],
    },
    {
      resourceType: "Condition",
      id: i.conditionId,
      extension: [
        {
          url: "http://hl7.org/fhir/us/ecr/StructureDefinition/eicr-trigger-code-flag-extension",
          extension: [{ url: "triggerCodeValueSet", valueOid: "2.16.840.1.114222.4.11.7508" }],
        },
      ],
      code: { coding: [{ system: SYS.icd10, code: i.trigger.code, display: i.trigger.display }] },
      subject: { reference: ref("Patient", i.patient.id) },
    },
    { resourceType: "Practitioner", id: i.provider.id, name: [{ text: i.provider.displayName }] },
    { resourceType: "Organization", id: i.organization.id, name: i.organization.name },
    {
      resourceType: "Location",
      id: i.facility.id,
      name: i.facility.name,
      address: { state: i.facility.state, country: "US" },
      ...(i.facility.npi ? { identifier: [{ system: SYS.npi, value: i.facility.npi }] } : {}),
    },
  ];
  return {
    resourceType: "Bundle",
    id: i.reportId,
    meta: { profile: ["http://hl7.org/fhir/us/ecr/StructureDefinition/eicr-document-bundle"] },
    identifier: { system: "urn:ietf:rfc:3986", value: `urn:uuid:${i.reportId}` },
    type: "document",
    timestamp: i.now.toISOString(),
    entry: entries.map((r) => ({ fullUrl: `urn:uuid:${r.id as string}`, resource: r })),
  };
}

export interface ReportabilityResponse {
  determination: "REPORTABLE" | "MAY_BE_REPORTABLE" | "NOT_REPORTABLE";
  jurisdiction: string;
  condition: string;
  timeframe: string | null;
  responsibleAgency: string;
}

/**
 * Jurisdiction rule table used by the sandbox public-health router in place of RCKMS. Conditions
 * are reportable everywhere unless a jurisdiction lists an exception; timeframes vary by condition.
 */
export const IMMEDIATE_CONDITIONS = new Set(["Measles", "Meningococcal disease", "Rabies", "Typhoid fever"]);

export function sandboxReportability(
  trigger: TriggerCode,
  jurisdiction: string,
  exceptions: Record<string, string[]> = {},
): ReportabilityResponse {
  const excluded = (exceptions[jurisdiction] ?? []).includes(trigger.condition);
  return {
    determination: excluded ? "NOT_REPORTABLE" : "REPORTABLE",
    jurisdiction,
    condition: trigger.condition,
    timeframe: excluded
      ? null
      : IMMEDIATE_CONDITIONS.has(trigger.condition)
        ? "Immediately (within 24 hours)"
        : "Within 3 business days",
    responsibleAgency: `${jurisdiction} Department of Public Health`,
  };
}
