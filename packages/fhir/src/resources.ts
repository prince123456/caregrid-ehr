/**
 * Mapping from CareGrid rows to FHIR R4 resources conforming to US Core 6.1 profiles.
 * Plain data in, plain JSON out, so the API and tests share one implementation.
 */
export const US_CORE = "http://hl7.org/fhir/us/core/StructureDefinition";
export const SYS = {
  mrn: "urn:caregrid:mrn",
  npi: "http://hl7.org/fhir/sid/us-npi",
  icd10: "http://hl7.org/fhir/sid/icd-10-cm",
  snomed: "http://snomed.info/sct",
  loinc: "http://loinc.org",
  ucum: "http://unitsofmeasure.org",
  v3ActCode: "http://terminology.hl7.org/CodeSystem/v3-ActCode",
  conditionClinical: "http://terminology.hl7.org/CodeSystem/condition-clinical",
  conditionCategory: "http://terminology.hl7.org/CodeSystem/condition-category",
  obsCategory: "http://terminology.hl7.org/CodeSystem/observation-category",
} as const;

export type Json = Record<string, unknown>;

export interface PatientRow {
  id: string;
  mrn: string;
  givenName: string;
  familyName: string;
  birthDate: Date;
  sex: string | null;
  preferredLanguage: string;
  state: string | null;
}

const isoDate = (d: Date) => d.toISOString().slice(0, 10);

export function toPatient(p: PatientRow): Json {
  const gender =
    ({ female: "female", male: "male", other: "other" } as Record<string, string>)[
      (p.sex ?? "").toLowerCase()
    ] ?? "unknown";
  return {
    resourceType: "Patient",
    id: p.id,
    meta: { profile: [`${US_CORE}/us-core-patient`] },
    identifier: [
      {
        use: "usual",
        type: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/v2-0203", code: "MR" }] },
        system: SYS.mrn,
        value: p.mrn,
      },
    ],
    name: [{ use: "official", family: p.familyName, given: [p.givenName] }],
    gender,
    birthDate: isoDate(p.birthDate),
    ...(p.state ? { address: [{ state: p.state, country: "US" }] } : {}),
    communication: [
      { language: { coding: [{ system: "urn:ietf:bcp:47", code: p.preferredLanguage }] }, preferred: true },
    ],
  };
}

export function toPractitioner(u: { id: string; displayName: string; npi?: string | null }): Json {
  return {
    resourceType: "Practitioner",
    id: u.id,
    meta: { profile: [`${US_CORE}/us-core-practitioner`] },
    identifier: u.npi ? [{ system: SYS.npi, value: u.npi }] : [],
    name: [{ text: u.displayName }],
  };
}

export function toOrganization(o: { id: string; name: string; npi?: string | null }): Json {
  return {
    resourceType: "Organization",
    id: o.id,
    meta: { profile: [`${US_CORE}/us-core-organization`] },
    active: true,
    identifier: o.npi ? [{ system: SYS.npi, value: o.npi }] : [],
    name: o.name,
  };
}

export function toLocation(f: { id: string; name: string; state: string; organizationId: string }): Json {
  return {
    resourceType: "Location",
    id: f.id,
    meta: { profile: [`${US_CORE}/us-core-location`] },
    name: f.name,
    address: { state: f.state, country: "US" },
    managingOrganization: { reference: `Organization/${f.organizationId}` },
  };
}

export interface EncounterRow {
  id: string;
  patientId: string;
  providerUserId: string;
  facilityId: string;
  mode: "IN_PERSON" | "VIDEO" | "AUDIO_ONLY";
  status: "OPEN" | "READY_TO_BILL" | "CLOSED";
  startedAt: Date;
  endedAt: Date | null;
}

export function toEncounter(e: EncounterRow): Json {
  const cls =
    e.mode === "IN_PERSON" ? { code: "AMB", display: "ambulatory" } : { code: "VR", display: "virtual" };
  return {
    resourceType: "Encounter",
    id: e.id,
    meta: { profile: [`${US_CORE}/us-core-encounter`] },
    status: e.endedAt ? "finished" : "in-progress",
    class: { system: SYS.v3ActCode, ...cls },
    type: [
      {
        coding: [
          {
            system: SYS.snomed,
            code: "185317003",
            display: e.mode === "IN_PERSON" ? "Office visit" : "Telephone/video encounter",
          },
        ],
        text: e.mode,
      },
    ],
    subject: { reference: `Patient/${e.patientId}` },
    participant: [{ individual: { reference: `Practitioner/${e.providerUserId}` } }],
    period: { start: e.startedAt.toISOString(), ...(e.endedAt ? { end: e.endedAt.toISOString() } : {}) },
    location: [{ location: { reference: `Location/${e.facilityId}` } }],
  };
}

export interface ConditionRow {
  id: string;
  patientId: string;
  encounterId: string | null;
  icd10: string;
  snomed: string | null;
  display: string;
  clinicalStatus: string;
  onsetDate: Date | null;
  createdAt: Date;
}

export function toCondition(c: ConditionRow): Json {
  return {
    resourceType: "Condition",
    id: c.id,
    meta: { profile: [`${US_CORE}/us-core-condition-encounter-diagnosis`] },
    clinicalStatus: { coding: [{ system: SYS.conditionClinical, code: c.clinicalStatus }] },
    category: [{ coding: [{ system: SYS.conditionCategory, code: "encounter-diagnosis" }] }],
    code: {
      coding: [
        { system: SYS.icd10, code: c.icd10, display: c.display },
        ...(c.snomed ? [{ system: SYS.snomed, code: c.snomed }] : []),
      ],
      text: c.display,
    },
    subject: { reference: `Patient/${c.patientId}` },
    ...(c.encounterId ? { encounter: { reference: `Encounter/${c.encounterId}` } } : {}),
    ...(c.onsetDate ? { onsetDateTime: isoDate(c.onsetDate) } : {}),
    recordedDate: c.createdAt.toISOString(),
  };
}

export interface ObservationRow {
  id: string;
  patientId: string;
  encounterId: string | null;
  category: string;
  loinc: string;
  display: string;
  valueNumber: number | null;
  valueText: string | null;
  unit: string | null;
  effectiveAt: Date;
}

export function toObservation(o: ObservationRow): Json {
  return {
    resourceType: "Observation",
    id: o.id,
    meta: {
      profile: [
        o.category === "vital-signs"
          ? "http://hl7.org/fhir/StructureDefinition/vitalsigns"
          : `${US_CORE}/us-core-observation-clinical-result`,
      ],
    },
    status: "final",
    category: [{ coding: [{ system: SYS.obsCategory, code: o.category }] }],
    code: { coding: [{ system: SYS.loinc, code: o.loinc, display: o.display }], text: o.display },
    subject: { reference: `Patient/${o.patientId}` },
    ...(o.encounterId ? { encounter: { reference: `Encounter/${o.encounterId}` } } : {}),
    effectiveDateTime: o.effectiveAt.toISOString(),
    ...(o.valueNumber !== null
      ? {
          valueQuantity: {
            value: o.valueNumber,
            unit: o.unit ?? undefined,
            system: SYS.ucum,
            code: o.unit ?? undefined,
          },
        }
      : { valueString: o.valueText ?? "" }),
  };
}

export interface SignedNoteRow {
  id: string;
  patientId: string;
  encounterId: string;
  authorUserId: string;
  signedAt: Date;
  subjective: string;
  objective: string;
  assessment: string;
  plan: string;
  contentHash: string | null;
}

/** Signed clinical note as a US Core DocumentReference (LOINC 11506-3 Progress note). */
export function toDocumentReference(n: SignedNoteRow): Json {
  const text = `SUBJECTIVE\n${n.subjective}\n\nOBJECTIVE\n${n.objective}\n\nASSESSMENT\n${n.assessment}\n\nPLAN\n${n.plan}\n`;
  return {
    resourceType: "DocumentReference",
    id: n.id,
    meta: { profile: [`${US_CORE}/us-core-documentreference`] },
    status: "current",
    docStatus: "final",
    type: { coding: [{ system: SYS.loinc, code: "11506-3", display: "Progress note" }] },
    category: [
      {
        coding: [
          {
            system: "http://hl7.org/fhir/us/core/CodeSystem/us-core-documentreference-category",
            code: "clinical-note",
          },
        ],
      },
    ],
    subject: { reference: `Patient/${n.patientId}` },
    date: n.signedAt.toISOString(),
    author: [{ reference: `Practitioner/${n.authorUserId}` }],
    content: [
      {
        attachment: {
          contentType: "text/plain; charset=utf-8",
          data: Buffer.from(text, "utf8").toString("base64"),
          ...(n.contentHash ? { hash: Buffer.from(n.contentHash, "hex").toString("base64") } : {}),
        },
      },
    ],
    context: { encounter: [{ reference: `Encounter/${n.encounterId}` }] },
  };
}

export function searchBundle(resources: Json[], selfUrl: string): Json {
  return {
    resourceType: "Bundle",
    type: "searchset",
    total: resources.length,
    link: [{ relation: "self", url: selfUrl }],
    entry: resources.map((r) => ({
      fullUrl: `${r.resourceType as string}/${r.id as string}`,
      resource: r,
      search: { mode: "match" },
    })),
  };
}

export function operationOutcome(
  code: string,
  diagnostics: string,
  severity: "error" | "warning" = "error",
): Json {
  return { resourceType: "OperationOutcome", issue: [{ severity, code, diagnostics }] };
}
