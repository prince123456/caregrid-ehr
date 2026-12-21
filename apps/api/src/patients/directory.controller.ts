import { Body, Controller, Get, Param, ParseUUIDPipe, Post } from "@nestjs/common";
import { z } from "zod";
import {
  DataCategory,
  DEFAULT_SENSITIVITY_RULES,
  evaluateAccess,
  Permission,
  type SensitivityLabel,
} from "@caregrid/shared";
import { Audited, RequirePermissions } from "../common/decorators.js";
import { RequestContextStore } from "../common/request-context.js";
import { ZodPipe } from "../common/zod-pipe.js";
import { PatientAccessService } from "../access/patient-access.service.js";
import { PrismaService, type Tx } from "../database/prisma.service.js";

const RegisterBody = z.object({
  givenName: z.string().trim().min(1).max(100),
  familyName: z.string().trim().min(1).max(100),
  birthDate: z.iso.date(),
  sex: z.enum(["female", "male", "other", "unknown"]).default("unknown"),
  state: z.string().trim().length(2).toUpperCase().optional(),
  preferredLanguage: z.string().trim().min(2).max(8).default("en"),
});

const SearchBody = z.object({ query: z.string().trim().max(100).default("") });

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
      const patients = await tx.patient.findMany({
        where: {
          deletedAt: null,
          ...(q
            ? {
                OR: [
                  { familyName: { contains: q, mode: "insensitive" } },
                  { givenName: { contains: q, mode: "insensitive" } },
                  { mrn: { equals: q } },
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
          labels: true,
        },
      });
      const rels = await tx.careRelationship.findMany({
        where: {
          userId: ctx.principal!.userId,
          patientId: { in: patients.map((p) => p.id) },
          startsAt: { lte: now },
          OR: [{ endsAt: null }, { endsAt: { gt: now } }],
        },
        select: { patientId: true, facilityId: true },
      });
      return { patients, rels };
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
          };
    });
  }

  @Post()
  @RequirePermissions(Permission.PATIENT_DEMOGRAPHICS_WRITE)
  @Audited({ action: "CREATE", resourceType: "Patient" })
  async register(@Body(new ZodPipe(RegisterBody)) body: z.infer<typeof RegisterBody>) {
    const ctx = RequestContextStore.require();
    const orgId = ctx.tenant!.organizationId!;
    const row = await this.db.tenant(async (tx: Tx) => {
      const count = await tx.patient.count();
      const mrn = `MRN${String(100000 + count + 1)}`;
      return tx.patient.create({
        data: {
          organizationId: orgId,
          mrn,
          givenName: body.givenName,
          familyName: body.familyName,
          birthDate: new Date(`${body.birthDate}T00:00:00Z`),
          sex: body.sex,
          state: body.state,
          preferredLanguage: body.preferredLanguage,
        },
        select: { id: true, mrn: true },
      });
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
      const [patient, conditions, observations, encounters, ecr] = await Promise.all([
        tx.patient.findFirstOrThrow({
          where: { id: patientId },
          select: {
            id: true,
            mrn: true,
            givenName: true,
            familyName: true,
            birthDate: true,
            sex: true,
            state: true,
            preferredLanguage: true,
            labels: true,
          },
        }),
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
      return { patient, conditions, observations, encounters: visible, ecrReports: ecr };
    });
  }
}
