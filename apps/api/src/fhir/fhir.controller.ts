import { Controller, Get, Header, NotFoundException, Param, ParseUUIDPipe, Query } from "@nestjs/common";
import { z } from "zod";
import {
  searchBundle,
  toCondition,
  toDocumentReference,
  toEncounter,
  toObservation,
  toOrganization,
  toPatient,
  toPractitioner,
} from "@caregrid/fhir";
import { DataCategory, Permission } from "@caregrid/shared";
import { Audited, Public, RequireFeature, RequirePermissions } from "../common/decorators.js";
import { RequestContextStore } from "../common/request-context.js";
import { ZodPipe } from "../common/zod-pipe.js";
import { PatientAccessService } from "../access/patient-access.service.js";
import { PrismaService, type Tx } from "../database/prisma.service.js";

const FHIR_JSON = "application/fhir+json; charset=utf-8";
const PatientQuery = z.object({ patient: z.uuid(), category: z.string().max(40).optional() });

/**
 * FHIR R4 read API (US Core profiles) over the same RBAC + ABAC + audit pipeline as the rest of
 * the API. Release 1: staff bearer sessions. SMART on FHIR app launch arrives in Release 2.
 * Search is by patient id only: identifying search parameters never travel in URLs.
 */
@Controller("fhir/r4")
@RequireFeature("interop.fhir_api")
export class FhirController {
  constructor(
    private readonly db: PrismaService,
    private readonly access: PatientAccessService,
  ) {}

  @Get("metadata")
  @Public()
  @Header("Content-Type", FHIR_JSON)
  metadata() {
    const types = [
      "Patient",
      "Encounter",
      "Condition",
      "Observation",
      "DocumentReference",
      "Practitioner",
      "Organization",
    ];
    return {
      resourceType: "CapabilityStatement",
      status: "active",
      date: "2026-12-21",
      kind: "instance",
      software: { name: "CareGrid EHR", version: "0.2.0" },
      fhirVersion: "4.0.1",
      format: ["application/fhir+json"],
      implementationGuide: ["http://hl7.org/fhir/us/core/ImplementationGuide/hl7.fhir.us.core"],
      rest: [
        {
          mode: "server",
          security: {
            description:
              "Bearer session token with MFA. Every read is checked against care relationships and audited.",
          },
          resource: types.map((type) => ({
            type,
            interaction: [
              { code: "read" },
              ...(type === "Practitioner" || type === "Organization" ? [] : [{ code: "search-type" }]),
            ],
            ...(type !== "Patient" && type !== "Practitioner" && type !== "Organization"
              ? { searchParam: [{ name: "patient", type: "reference" }] }
              : {}),
          })),
        },
      ],
    };
  }

  private self(path: string) {
    return `/api/v1/fhir/r4/${path}`;
  }

  @Get("Patient/:id")
  @Header("Content-Type", FHIR_JSON)
  @RequirePermissions(Permission.PATIENT_RECORD_ACCESS)
  @Audited({ action: "READ", resourceType: "FHIR.Patient" })
  async patient(@Param("id", new ParseUUIDPipe()) id: string) {
    await this.access.authorize(id, DataCategory.DEMOGRAPHICS, "read");
    const p = await this.db.tenant((tx: Tx) => tx.patient.findFirst({ where: { id, deletedAt: null } }));
    if (!p) throw new NotFoundException({ code: "NOT_FOUND", message: "Patient not found" });
    return toPatient(p);
  }

  @Get("Encounter")
  @Header("Content-Type", FHIR_JSON)
  @RequirePermissions(Permission.PATIENT_RECORD_ACCESS)
  @Audited({ action: "SEARCH", resourceType: "FHIR.Encounter" })
  async encounters(@Query(new ZodPipe(PatientQuery)) q: z.infer<typeof PatientQuery>) {
    await this.access.authorize(q.patient, DataCategory.CLINICAL, "read");
    const rows = await this.db.tenant((tx: Tx) =>
      tx.encounter.findMany({
        where: { patientId: q.patient, deletedAt: null },
        orderBy: { startedAt: "desc" },
        take: 100,
      }),
    );
    return searchBundle(rows.map(toEncounter), this.self(`Encounter?patient=${q.patient}`));
  }

  @Get("Condition")
  @Header("Content-Type", FHIR_JSON)
  @RequirePermissions(Permission.PATIENT_RECORD_ACCESS)
  @Audited({ action: "SEARCH", resourceType: "FHIR.Condition" })
  async conditions(@Query(new ZodPipe(PatientQuery)) q: z.infer<typeof PatientQuery>) {
    await this.access.authorize(q.patient, DataCategory.CLINICAL, "read");
    const rows = await this.db.tenant((tx: Tx) =>
      tx.condition.findMany({ where: { patientId: q.patient, deletedAt: null }, take: 200 }),
    );
    return searchBundle(rows.map(toCondition), this.self(`Condition?patient=${q.patient}`));
  }

  @Get("Observation")
  @Header("Content-Type", FHIR_JSON)
  @RequirePermissions(Permission.PATIENT_RECORD_ACCESS)
  @Audited({ action: "SEARCH", resourceType: "FHIR.Observation" })
  async observations(@Query(new ZodPipe(PatientQuery)) q: z.infer<typeof PatientQuery>) {
    await this.access.authorize(q.patient, DataCategory.CLINICAL, "read");
    const rows = await this.db.tenant((tx: Tx) =>
      tx.observation.findMany({
        where: { patientId: q.patient, ...(q.category ? { category: q.category } : {}) },
        orderBy: { effectiveAt: "desc" },
        take: 200,
      }),
    );
    return searchBundle(rows.map(toObservation), this.self(`Observation?patient=${q.patient}`));
  }

  @Get("DocumentReference")
  @Header("Content-Type", FHIR_JSON)
  @RequirePermissions(Permission.PATIENT_RECORD_ACCESS)
  @Audited({ action: "SEARCH", resourceType: "FHIR.DocumentReference" })
  async documents(@Query(new ZodPipe(PatientQuery)) q: z.infer<typeof PatientQuery>) {
    await this.access.authorize(q.patient, DataCategory.CLINICAL, "read");
    const uid = RequestContextStore.require().principal!.userId;
    const rows = await this.db.tenant((tx: Tx) =>
      tx.note.findMany({
        where: { patientId: q.patient, status: "SIGNED", deletedAt: null },
        orderBy: { signedAt: "desc" },
        take: 100,
      }),
    );
    const visible = rows.filter(
      (n) => !(n.labels as string[]).includes("PSYCHOTHERAPY_NOTE") || n.authorUserId === uid,
    );
    return searchBundle(
      visible.map((n) => toDocumentReference({ ...n, signedAt: n.signedAt! })),
      this.self(`DocumentReference?patient=${q.patient}`),
    );
  }

  @Get("Practitioner/:id")
  @Header("Content-Type", FHIR_JSON)
  @RequirePermissions(Permission.FACILITY_READ)
  @Audited({ action: "READ", resourceType: "FHIR.Practitioner" })
  async practitioner(@Param("id", new ParseUUIDPipe()) id: string) {
    const u = await this.db.tenant((tx: Tx) =>
      tx.user.findFirst({ where: { id, kind: "STAFF" }, select: { id: true, displayName: true } }),
    );
    if (!u) throw new NotFoundException({ code: "NOT_FOUND", message: "Practitioner not found" });
    return toPractitioner(u);
  }

  @Get("Organization/:id")
  @Header("Content-Type", FHIR_JSON)
  @RequirePermissions(Permission.FACILITY_READ)
  @Audited({ action: "READ", resourceType: "FHIR.Organization" })
  async organization(@Param("id", new ParseUUIDPipe()) id: string) {
    const o = await this.db.tenant((tx: Tx) =>
      tx.organization.findFirst({ where: { id }, select: { id: true, name: true } }),
    );
    if (!o) throw new NotFoundException({ code: "NOT_FOUND", message: "Organization not found" });
    return toOrganization(o);
  }
}
