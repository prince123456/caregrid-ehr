import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from "@nestjs/common";
import { z } from "zod";
import {
  anyRoleHasPermission,
  DataCategory,
  DEFAULT_SENSITIVITY_RULES,
  evaluateAccess,
  Permission,
  type SensitivityLabel,
} from "@caregrid/shared";
import { Audited, RequirePermissions } from "../common/decorators.js";
import { AccessDeniedError } from "../common/errors.js";
import { RequestContextStore } from "../common/request-context.js";
import { ZodPipe } from "../common/zod-pipe.js";
import { PatientAccessService } from "../access/patient-access.service.js";
import { PrismaService, type Tx } from "../database/prisma.service.js";

const opt = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => (v === "" ? undefined : v));
/** Registration details. Insurance fields need patient.insurance:write. */
const Demographics = z.object({
  middleName: opt(100),
  preferredName: opt(100),
  sex: z.enum(["female", "male", "other", "unknown"]).optional(),
  genderIdentity: opt(60),
  maritalStatus: opt(30),
  race: opt(60),
  ethnicity: opt(60),
  preferredLanguage: z.string().trim().min(2).max(8).optional(),
  phone: opt(30),
  email: z
    .union([z.email().max(200), z.literal("")])
    .optional()
    .transform((v) => v || undefined),
  addressLine1: opt(200),
  addressLine2: opt(200),
  city: opt(100),
  state: z
    .string()
    .trim()
    .length(2)
    .toUpperCase()
    .optional()
    .or(z.literal("").transform(() => undefined)),
  postalCode: opt(10),
  emergencyName: opt(100),
  emergencyRelation: opt(50),
  emergencyPhone: opt(30),
  pharmacy: opt(200),
  insurancePayer: opt(100),
  insuranceMemberId: opt(50),
  insuranceGroup: opt(50),
  insuranceSubscriber: opt(100),
});
const INSURANCE_FIELDS = [
  "insurancePayer",
  "insuranceMemberId",
  "insuranceGroup",
  "insuranceSubscriber",
] as const;
const RegisterBody = Demographics.extend({
  givenName: z.string().trim().min(1).max(100),
  familyName: z.string().trim().min(1).max(100),
  birthDate: z.iso.date(),
  sex: z.enum(["female", "male", "other", "unknown"]).default("unknown"),
  preferredLanguage: z.string().trim().min(2).max(8).default("en"),
  allergies: z
    .array(z.object({ substance: z.string().trim().min(1).max(100), reaction: opt(200) }))
    .max(20)
    .default([]),
  noKnownAllergies: z.boolean().default(false),
});
const UpdateBody = Demographics.extend({
  givenName: z.string().trim().min(1).max(100).optional(),
  familyName: z.string().trim().min(1).max(100).optional(),
  birthDate: z.iso.date().optional(),
});
const SearchBody = z.object({
  query: z.string().trim().max(100).default(""),
  /** all patients, today's scheduled patients at the current facility, or recently seen. */
  filter: z.enum(["all", "today", "recent"]).default("all"),
});
const AllergyBody = z.object({
  substance: z.string().trim().min(1).max(100),
  reaction: opt(200),
  severity: z.enum(["mild", "moderate", "severe"]).default("moderate"),
});
const MedicationBody = z.object({
  name: z.string().trim().min(1).max(200),
  dose: opt(60),
  route: opt(40),
  frequency: opt(60),
  startedOn: z.iso.date().optional(),
});
const StatusBody = z.object({ status: z.enum(["active", "inactive", "resolved", "entered-in-error"]) });

const DEMOGRAPHIC_SELECT = {
  id: true,
  mrn: true,
  givenName: true,
  middleName: true,
  familyName: true,
  preferredName: true,
  birthDate: true,
  sex: true,
  genderIdentity: true,
  maritalStatus: true,
  race: true,
  ethnicity: true,
  state: true,
  preferredLanguage: true,
  phone: true,
  email: true,
  addressLine1: true,
  addressLine2: true,
  city: true,
  postalCode: true,
  emergencyName: true,
  emergencyRelation: true,
  emergencyPhone: true,
  pharmacy: true,
  insurancePayer: true,
  insuranceMemberId: true,
  insuranceGroup: true,
  insuranceSubscriber: true,
  labels: true,
  createdAt: true,
} as const;

/** Drop insurance details for roles that may not read them. */
function maskInsurance<T extends Record<string, unknown>>(row: T, roles: readonly string[]): T {
  if (anyRoleHasPermission(roles as never, Permission.PATIENT_INSURANCE_READ)) return row;
  const out: Record<string, unknown> = { ...row };
  for (const f of INSURANCE_FIELDS) delete out[f];
  return out as T;
}

/** Patient list, search (POST: no PHI in URLs) and registration. Chart reads go through ABAC. */
@Controller("patients")
export class PatientDirectoryController {
  constructor(
    private readonly db: PrismaService,
    private readonly access: PatientAccessService,
  ) {}

  @Post("search")
  @RequirePermissions(Permission.PATIENT_DEMOGRAPHICS_READ)
  @Audited({ action: "SEARCH", resourceType: "Patient" })
  async search(@Body(new ZodPipe(SearchBody)) body: z.infer<typeof SearchBody>) {
    const ctx = RequestContextStore.require();
    const tenant = ctx.tenant!;
    const q = body.query;
    const now = new Date();
    const rows = await this.db.tenant(async (tx: Tx) => {
      let idFilter: string[] | undefined;
      if (body.filter === "today") {
        const start = new Date(now);
        start.setUTCHours(0, 0, 0, 0);
        const end = new Date(start.getTime() + 86_400_000);
        const appts = await tx.appointment.findMany({
          where: {
            startsAt: { gte: start, lt: end },
            status: { notIn: ["CANCELLED"] },
            ...(tenant.facilityId ? { facilityId: tenant.facilityId } : {}),
          },
          select: { patientId: true },
        });
        idFilter = [...new Set(appts.map((a) => a.patientId))];
      } else if (body.filter === "recent") {
        const encs = await tx.encounter.findMany({
          where: { startedAt: { gte: new Date(now.getTime() - 30 * 86_400_000) }, deletedAt: null },
          select: { patientId: true },
          orderBy: { startedAt: "desc" },
          take: 200,
        });
        idFilter = [...new Set(encs.map((e) => e.patientId))];
      }
      const patients = await tx.patient.findMany({
        where: {
          deletedAt: null,
          ...(idFilter ? { id: { in: idFilter } } : {}),
          ...(q
            ? {
                OR: [
                  { familyName: { contains: q, mode: "insensitive" } },
                  { givenName: { contains: q, mode: "insensitive" } },
                  { mrn: { equals: q.toUpperCase() } },
                  { phone: { contains: q } },
                ],
              }
            : {}),
        },
        orderBy: [{ familyName: "asc" }, { givenName: "asc" }],
        take: 50,
        select: {
          id: true,
          organizationId: true,
          mrn: true,
          givenName: true,
          familyName: true,
          birthDate: true,
          sex: true,
          state: true,
          phone: true,
          labels: true,
        },
      });
      const ids = patients.map((p) => p.id);
      const [lastVisits, nextAppts] = await Promise.all([
        tx.encounter.groupBy({
          by: ["patientId"],
          where: { patientId: { in: ids }, deletedAt: null },
          _max: { startedAt: true },
        }),
        tx.appointment.groupBy({
          by: ["patientId"],
          where: { patientId: { in: ids }, startsAt: { gte: now }, status: { in: ["BOOKED", "ARRIVED"] } },
          _min: { startsAt: true },
        }),
      ]);
      const rels = await tx.careRelationship.findMany({
        where: {
          userId: ctx.principal!.userId,
          patientId: { in: patients.map((p) => p.id) },
          startsAt: { lte: now },
          OR: [{ endsAt: null }, { endsAt: { gt: now } }],
        },
        select: { patientId: true, facilityId: true },
      });
      return {
        patients,
        rels,
        last: new Map(lastVisits.map((v) => [v.patientId, v._max.startedAt])),
        next: new Map(nextAppts.map((v) => [v.patientId, v._min.startsAt])),
      };
    });
    ctx.audit.metadata.resultCount = rows.patients.length;
    // Restricted records (e.g. VIP) appear masked unless the user may open them.
    return rows.patients.map((p) => {
      const decision = evaluateAccess({
        subject: {
          userId: ctx.principal!.userId,
          roles: tenant.roles,
          organizationId: tenant.organizationId,
          affiliatedFacilityIds: tenant.affiliatedFacilityIds,
        },
        patient: { id: p.id, organizationId: p.organizationId, labels: p.labels as SensitivityLabel[] },
        category: DataCategory.DEMOGRAPHICS,
        mode: "read",
        facts: {
          careRelationshipFacilityIds: rows.rels.filter((r) => r.patientId === p.id).map((r) => r.facilityId),
          activeBreakGlass: false,
        },
        rules: DEFAULT_SENSITIVITY_RULES,
      });
      const restricted = !decision.allow || p.labels.length > 0;
      return restricted && !decision.allow
        ? { id: p.id, mrn: p.mrn, restricted: true, labels: p.labels, displayName: "Restricted record" }
        : {
            id: p.id,
            mrn: p.mrn,
            restricted: false,
            labels: p.labels,
            displayName: `${p.familyName}, ${p.givenName}`,
            birthDate: p.birthDate.toISOString().slice(0, 10),
            sex: p.sex,
            state: p.state,
            phone: p.phone,
            lastVisitAt: rows.last.get(p.id) ?? null,
            nextAppointmentAt: rows.next.get(p.id) ?? null,
          };
    });
  }

  @Post()
  @RequirePermissions(Permission.PATIENT_DEMOGRAPHICS_WRITE)
  @Audited({ action: "CREATE", resourceType: "Patient" })
  async register(@Body(new ZodPipe(RegisterBody)) body: z.infer<typeof RegisterBody>) {
    const ctx = RequestContextStore.require();
    const orgId = ctx.tenant!.organizationId!;
    const { allergies, noKnownAllergies, ...demo } = body;
    if (!anyRoleHasPermission(ctx.tenant!.roles, Permission.PATIENT_INSURANCE_WRITE))
      for (const f of INSURANCE_FIELDS) delete (demo as Record<string, unknown>)[f];
    const row = await this.db.tenant(async (tx: Tx) => {
      const count = await tx.patient.count();
      const mrn = `MRN${String(100000 + count + 1)}`;
      const p = await tx.patient.create({
        data: {
          ...demo,
          organizationId: orgId,
          mrn,
          birthDate: new Date(`${body.birthDate}T00:00:00Z`),
          registeredById: ctx.principal!.userId,
        },
        select: { id: true, mrn: true },
      });
      const list = noKnownAllergies
        ? [{ substance: "No known drug allergies", reaction: undefined }]
        : allergies;
      if (list.length > 0)
        await tx.patientAllergy.createMany({
          data: list.map((a) => ({
            organizationId: orgId,
            patientId: p.id,
            substance: a.substance,
            reaction: a.reaction,
            severity: noKnownAllergies ? "mild" : "moderate",
            recordedById: ctx.principal!.userId,
          })),
        });
      return p;
    });
    ctx.audit.patientId = row.id;
    ctx.audit.resourceId = row.id;
    return row;
  }

  /** The chart: problems, vitals, encounters and notes. Clinical category (care relationship or BTG). */
  @Get(":patientId/chart")
  @RequirePermissions(Permission.PATIENT_RECORD_ACCESS)
  @Audited({ action: "READ", resourceType: "PatientChart" })
  async chart(@Param("patientId", new ParseUUIDPipe()) patientId: string) {
    const ctx = RequestContextStore.require();
    await this.access.authorize(patientId, DataCategory.CLINICAL, "read");
    return this.db.tenant(async (tx: Tx) => {
      const [patient, conditions, observations, encounters, ecr, allergies, medications] = await Promise.all([
        tx.patient.findFirstOrThrow({ where: { id: patientId }, select: DEMOGRAPHIC_SELECT }),
        tx.condition.findMany({ where: { patientId, deletedAt: null }, orderBy: { createdAt: "desc" } }),
        tx.observation.findMany({ where: { patientId }, orderBy: { effectiveAt: "desc" }, take: 50 }),
        tx.encounter.findMany({
          where: { patientId, deletedAt: null },
          orderBy: { startedAt: "desc" },
          take: 25,
          include: {
            notes: {
              where: { deletedAt: null },
              select: {
                id: true,
                status: true,
                sections: true,
                subjective: true,
                objective: true,
                assessment: true,
                plan: true,
                authorUserId: true,
                signedAt: true,
                aiModel: true,
                editedPercent: true,
                labels: true,
                addenda: { orderBy: { createdAt: "asc" } },
              },
            },
          },
        }),
        tx.ecrReport.findMany({
          where: { patientId },
          orderBy: { createdAt: "desc" },
          select: {
            id: true,
            triggerCode: true,
            triggerDisplay: true,
            jurisdiction: true,
            status: true,
            reportability: true,
            createdAt: true,
          },
        }),
        tx.patientAllergy.findMany({ where: { patientId }, orderBy: { createdAt: "asc" } }),
        tx.patientMedication.findMany({ where: { patientId }, orderBy: { createdAt: "asc" } }),
      ]);
      ctx.audit.metadata.encounterCount = encounters.length;
      // Psychotherapy-labelled notes are visible to their author only.
      const visible = encounters.map((e) => ({
        ...e,
        notes: e.notes.filter(
          (n) =>
            !(n.labels as string[]).includes("PSYCHOTHERAPY_NOTE") ||
            n.authorUserId === ctx.principal!.userId,
        ),
      }));
      return {
        patient: maskInsurance(patient, ctx.tenant!.roles),
        conditions,
        observations,
        encounters: visible,
        ecrReports: ecr,
        allergies,
        medications,
      };
    });
  }

  /** Registration details only (front desk): demographics category, no clinical data. */
  @Get(":patientId/profile")
  @RequirePermissions(Permission.PATIENT_DEMOGRAPHICS_READ)
  @Audited({ action: "READ", resourceType: "PatientDemographics" })
  async profile(@Param("patientId", new ParseUUIDPipe()) patientId: string) {
    const ctx = RequestContextStore.require();
    ctx.audit.patientId = patientId;
    ctx.audit.resourceId = patientId;
    await this.access.authorize(patientId, DataCategory.DEMOGRAPHICS, "read");
    const p = await this.db.tenant((tx: Tx) =>
      tx.patient.findFirstOrThrow({ where: { id: patientId, deletedAt: null }, select: DEMOGRAPHIC_SELECT }),
    );
    return maskInsurance(p, ctx.tenant!.roles);
  }

  @Patch(":patientId")
  @RequirePermissions(Permission.PATIENT_DEMOGRAPHICS_WRITE)
  @Audited({ action: "UPDATE", resourceType: "Patient" })
  async update(
    @Param("patientId", new ParseUUIDPipe()) patientId: string,
    @Body(new ZodPipe(UpdateBody)) body: z.infer<typeof UpdateBody>,
  ) {
    const ctx = RequestContextStore.require();
    ctx.audit.patientId = patientId;
    ctx.audit.resourceId = patientId;
    await this.access.authorize(patientId, DataCategory.DEMOGRAPHICS, "write");
    const data: Record<string, unknown> = { ...body };
    if (body.birthDate) data.birthDate = new Date(`${body.birthDate}T00:00:00Z`);
    const touchesInsurance = INSURANCE_FIELDS.some((f) => f in body && body[f] !== undefined);
    if (touchesInsurance && !anyRoleHasPermission(ctx.tenant!.roles, Permission.PATIENT_INSURANCE_WRITE))
      throw new AccessDeniedError("MISSING_PERMISSION", "Your role cannot change insurance details");
    ctx.audit.metadata.fields = Object.keys(body).filter((k) => body[k as keyof typeof body] !== undefined);
    return this.db.tenant((tx: Tx) =>
      tx.patient.update({ where: { id: patientId }, data, select: { id: true, mrn: true, updatedAt: true } }),
    );
  }

  @Post(":patientId/allergies")
  @RequirePermissions(Permission.PATIENT_CLINICAL_WRITE)
  @Audited({ action: "CREATE", resourceType: "AllergyIntolerance" })
  async addAllergy(
    @Param("patientId", new ParseUUIDPipe()) patientId: string,
    @Body(new ZodPipe(AllergyBody)) body: z.infer<typeof AllergyBody>,
  ) {
    const ctx = RequestContextStore.require();
    ctx.audit.patientId = patientId;
    await this.access.authorize(patientId, DataCategory.CLINICAL, "write");
    return this.db.tenant(async (tx: Tx) => {
      // Recording a real allergy retires a "no known allergies" entry.
      await tx.patientAllergy.updateMany({
        where: { patientId, status: "active", substance: "No known drug allergies" },
        data: { status: "inactive" },
      });
      return tx.patientAllergy.create({
        data: {
          ...body,
          organizationId: ctx.tenant!.organizationId!,
          patientId,
          recordedById: ctx.principal!.userId,
        },
      });
    });
  }

  @Patch(":patientId/allergies/:allergyId")
  @RequirePermissions(Permission.PATIENT_CLINICAL_WRITE)
  @Audited({ action: "UPDATE", resourceType: "AllergyIntolerance" })
  async setAllergyStatus(
    @Param("patientId", new ParseUUIDPipe()) patientId: string,
    @Param("allergyId", new ParseUUIDPipe()) allergyId: string,
    @Body(new ZodPipe(StatusBody)) body: z.infer<typeof StatusBody>,
  ) {
    const ctx = RequestContextStore.require();
    ctx.audit.patientId = patientId;
    ctx.audit.resourceId = allergyId;
    await this.access.authorize(patientId, DataCategory.CLINICAL, "write");
    return this.db.tenant(async (tx: Tx) => {
      const r = await tx.patientAllergy.updateMany({ where: { id: allergyId, patientId }, data: body });
      if (r.count === 0) throw new BadRequestException({ code: "NOT_FOUND", message: "Allergy not found" });
      return { id: allergyId, ...body };
    });
  }

  @Post(":patientId/medications")
  @RequirePermissions(Permission.PATIENT_CLINICAL_WRITE)
  @Audited({ action: "CREATE", resourceType: "MedicationStatement" })
  async addMedication(
    @Param("patientId", new ParseUUIDPipe()) patientId: string,
    @Body(new ZodPipe(MedicationBody)) body: z.infer<typeof MedicationBody>,
  ) {
    const ctx = RequestContextStore.require();
    ctx.audit.patientId = patientId;
    await this.access.authorize(patientId, DataCategory.CLINICAL, "write");
    return this.db.tenant((tx: Tx) =>
      tx.patientMedication.create({
        data: {
          ...body,
          startedOn: body.startedOn ? new Date(`${body.startedOn}T00:00:00Z`) : undefined,
          organizationId: ctx.tenant!.organizationId!,
          patientId,
          prescribedById: ctx.principal!.userId,
        },
      }),
    );
  }

  @Patch(":patientId/medications/:medicationId")
  @RequirePermissions(Permission.PATIENT_CLINICAL_WRITE)
  @Audited({ action: "UPDATE", resourceType: "MedicationStatement" })
  async setMedicationStatus(
    @Param("patientId", new ParseUUIDPipe()) patientId: string,
    @Param("medicationId", new ParseUUIDPipe()) medicationId: string,
    @Body(new ZodPipe(StatusBody)) body: z.infer<typeof StatusBody>,
  ) {
    const ctx = RequestContextStore.require();
    ctx.audit.patientId = patientId;
    ctx.audit.resourceId = medicationId;
    await this.access.authorize(patientId, DataCategory.CLINICAL, "write");
    return this.db.tenant(async (tx: Tx) => {
      const r = await tx.patientMedication.updateMany({ where: { id: medicationId, patientId }, data: body });
      if (r.count === 0)
        throw new BadRequestException({ code: "NOT_FOUND", message: "Medication not found" });
      return { id: medicationId, ...body };
    });
  }
}
