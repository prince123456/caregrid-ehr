import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from "@nestjs/common";
import { z } from "zod";
import { DataCategory, Permission } from "@caregrid/shared";
import { Audited, RequirePermissions } from "../common/decorators.js";
import { AccessDeniedError } from "../common/errors.js";
import { RequestContextStore } from "../common/request-context.js";
import { ZodPipe } from "../common/zod-pipe.js";
import { PatientAccessService } from "../access/patient-access.service.js";
import { PrismaService, type Tx } from "../database/prisma.service.js";

const BreakGlassBody = z.object({
  reasonCode: z.enum([
    "MEDICAL_EMERGENCY",
    "PATIENT_UNCONSCIOUS",
    "URGENT_CONTINUITY_OF_CARE",
    "PUBLIC_HEALTH_EMERGENCY",
    "OTHER",
  ]),
  justification: z.string().trim().min(20, "Explain the emergency in at least 20 characters").max(2000),
});

const CareRelationshipBody = z.object({
  userId: z.uuid(),
  facilityId: z.uuid(),
  kind: z.enum(["PANEL", "ENCOUNTER", "APPOINTMENT", "REFERRAL", "CARE_TEAM"]),
  endsAt: z.coerce.date().optional(),
});

const AccessCheckQuery = z.object({
  category: z.enum(["DEMOGRAPHICS", "INSURANCE", "CLINICAL", "PSYCHOTHERAPY", "BILLING"]).default("CLINICAL"),
});

/**
 * Phase 1 exposes the patient endpoints needed to exercise the access-control foundation.
 * Registration, demographics editing and the chart arrive in Phases 4–5 on top of these guards.
 */
@Controller("patients/:patientId")
export class PatientsController {
  constructor(
    private readonly access: PatientAccessService,
    private readonly db: PrismaService,
  ) {}

  /** Banner-level demographics (minimum necessary for front desk, scheduling, billing, clinicians). */
  @Get()
  @RequirePermissions(Permission.PATIENT_RECORD_ACCESS)
  @Audited({ action: "READ", resourceType: "Patient" })
  async get(@Param("patientId", new ParseUUIDPipe()) patientId: string) {
    await this.access.authorize(patientId, DataCategory.DEMOGRAPHICS, "read");
    return this.db.tenant((tx: Tx) =>
      tx.patient.findFirstOrThrow({
        where: { id: patientId, deletedAt: null },
        select: { id: true, mrn: true, givenName: true, familyName: true, birthDate: true, labels: true },
      }),
    );
  }

  /**
   * "Can I open this chart?" — used by global search's confirm-before-open step to decide whether
   * to show the chart or the break-the-glass prompt. Returns the decision only, never data.
   */
  @Get("access")
  @RequirePermissions(Permission.PATIENT_RECORD_ACCESS)
  @Audited({ action: "SEARCH", resourceType: "PatientAccessCheck" })
  async check(
    @Param("patientId", new ParseUUIDPipe()) patientId: string,
    @Query(new ZodPipe(AccessCheckQuery)) q: z.infer<typeof AccessCheckQuery>,
  ) {
    RequestContextStore.require().audit.patientId = patientId;
    const { decision, breakGlass } = await this.access.decide(patientId, q.category, "read");
    return decision.allow
      ? {
          allowed: true,
          basis: decision.basis,
          obligations: decision.obligations,
          breakGlassExpiresAt: breakGlass?.expiresAt ?? null,
        }
      : { allowed: false, reason: decision.reason, canBreakGlass: decision.canBreakGlass };
  }

  @Post("break-glass")
  @RequirePermissions(Permission.BREAK_GLASS)
  @Audited({ action: "BREAK_GLASS", resourceType: "BreakGlassEvent" })
  breakGlass(
    @Param("patientId", new ParseUUIDPipe()) patientId: string,
    @Body(new ZodPipe(BreakGlassBody)) body: z.infer<typeof BreakGlassBody>,
  ) {
    return this.access.breakTheGlass(patientId, body.reasonCode, body.justification);
  }

  @Post("break-glass/end")
  @RequirePermissions(Permission.BREAK_GLASS)
  @Audited({ action: "UPDATE", resourceType: "BreakGlassEvent" })
  endBreakGlass(@Param("patientId", new ParseUUIDPipe()) patientId: string) {
    return this.access.endBreakGlass(patientId);
  }

  @Post("care-relationships")
  @RequirePermissions(Permission.CARE_TEAM_MANAGE)
  @Audited({ action: "CREATE", resourceType: "CareRelationship" })
  async addCareRelationship(
    @Param("patientId", new ParseUUIDPipe()) patientId: string,
    @Body(new ZodPipe(CareRelationshipBody)) body: z.infer<typeof CareRelationshipBody>,
  ) {
    const ctx = RequestContextStore.require();
    const tenant = ctx.tenant!;
    ctx.audit.patientId = patientId;
    // Facility admins may only manage care teams at their own facility.
    if (
      tenant.facilityId &&
      tenant.facilityId !== body.facilityId &&
      !tenant.affiliatedFacilityIds.includes(body.facilityId)
    ) {
      throw new AccessDeniedError("NOT_AFFILIATED", "You cannot manage care teams at that facility");
    }
    return this.db.tenant(async (tx: Tx) => {
      const patient = await tx.patient.findFirst({
        where: { id: patientId, deletedAt: null },
        select: { organizationId: true },
      });
      const facility = await tx.facility.findFirst({ where: { id: body.facilityId }, select: { id: true } });
      const member = await tx.roleAssignment.findFirst({
        where: {
          userId: body.userId,
          revokedAt: null,
          OR: [{ facilityId: null }, { facilityId: body.facilityId }],
        },
        select: { id: true },
      });
      if (!patient || !facility || !member)
        throw new AccessDeniedError(
          "INVALID_CARE_RELATIONSHIP",
          "Patient, facility or clinician is not part of this organization",
        );
      const row = await tx.careRelationship.create({
        data: {
          organizationId: patient.organizationId,
          facilityId: body.facilityId,
          patientId,
          userId: body.userId,
          kind: body.kind,
          endsAt: body.endsAt,
          createdById: ctx.principal!.userId,
        },
        select: { id: true, kind: true, facilityId: true, userId: true, startsAt: true, endsAt: true },
      });
      ctx.audit.resourceId = row.id;
      return row;
    });
  }
}
