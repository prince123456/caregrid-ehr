import { Inject, Injectable, NotFoundException } from "@nestjs/common";
import {
  anyRoleHasPermission,
  DEFAULT_SENSITIVITY_RULES,
  evaluateAccess,
  Obligation,
  Permission,
  type AccessDecision,
  type AccessMode,
  type AccessResource,
  type DataCategory,
  type SensitivityLabel,
} from "@caregrid/shared";
import { APP_CONFIG, type AppConfig } from "../config/config.js";
import { AccessDeniedError } from "../common/errors.js";
import { RequestContextStore } from "../common/request-context.js";
import { AuditService } from "../audit/audit.service.js";
import { ComplianceService } from "../compliance/compliance.service.js";
import { PrismaService, type Tx } from "../database/prisma.service.js";
import type { BreakGlassReason } from "../generated/prisma/enums.js";

/**
 * ABAC enforcement for patient data. Gathers facts (care relationships at affiliated facilities,
 * active break-the-glass), asks the shared policy, and applies obligations (audit flags, alerts).
 * Every endpoint that returns patient data calls `authorize` before touching the data.
 */
@Injectable()
export class PatientAccessService {
  constructor(
    private readonly db: PrismaService,
    private readonly compliance: ComplianceService,
    private readonly audit: AuditService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async decide(patientId: string, category: DataCategory, mode: AccessMode, resource?: AccessResource) {
    const ctx = RequestContextStore.require();
    const principal = ctx.principal!;
    const tenant = ctx.tenant!;
    const now = new Date();

    const facts = await this.db.tenant(async (tx: Tx) => {
      // RLS already hides other tenants' patients: a cross-tenant id is indistinguishable from a missing one.
      const patient = await tx.patient.findFirst({
        where: { id: patientId, deletedAt: null },
        select: { id: true, organizationId: true, labels: true },
      });
      if (!patient) return null;
      const [relationships, breakGlass] = await Promise.all([
        tx.careRelationship.findMany({
          where: {
            patientId,
            userId: principal.userId,
            startsAt: { lte: now },
            OR: [{ endsAt: null }, { endsAt: { gt: now } }],
          },
          select: { facilityId: true },
        }),
        tx.breakGlassEvent.findFirst({
          where: { patientId, userId: principal.userId, endedAt: null, expiresAt: { gt: now } },
          select: { id: true, expiresAt: true },
        }),
      ]);
      return { patient, relationships, breakGlass };
    });
    if (!facts) throw new NotFoundException({ code: "PATIENT_NOT_FOUND", message: "Patient not found" });

    const decision = evaluateAccess({
      subject: {
        userId: principal.userId,
        roles: tenant.roles,
        organizationId: tenant.organizationId,
        affiliatedFacilityIds: tenant.affiliatedFacilityIds,
      },
      patient: {
        id: facts.patient.id,
        organizationId: facts.patient.organizationId,
        labels: facts.patient.labels as SensitivityLabel[],
      },
      category,
      mode,
      resource,
      facts: {
        careRelationshipFacilityIds: facts.relationships.map((r) => r.facilityId),
        activeBreakGlass: facts.breakGlass !== null,
      },
      rules: DEFAULT_SENSITIVITY_RULES,
    });
    return { decision, patient: facts.patient, breakGlass: facts.breakGlass };
  }

  /** Throws unless access is allowed; records obligations on the request's audit event. */
  async authorize(
    patientId: string,
    category: DataCategory,
    mode: AccessMode,
    resource?: AccessResource,
  ): Promise<AccessDecision & { allow: true }> {
    const ctx = RequestContextStore.require();
    ctx.audit.patientId = patientId;
    ctx.audit.metadata.category = category;
    const { decision, patient, breakGlass } = await this.decide(patientId, category, mode, resource);
    if (!decision.allow) {
      ctx.audit.metadata.denyReason = decision.reason;
      throw new AccessDeniedError(decision.reason, "Access to this patient's record is not permitted", {
        canBreakGlass: decision.canBreakGlass,
      });
    }
    for (const o of decision.obligations) ctx.audit.flags.add(o);
    if (breakGlass && decision.basis === "BREAK_GLASS") ctx.audit.metadata.breakGlassId = breakGlass.id;
    if (decision.obligations.includes(Obligation.FLAG_FOR_REVIEW)) {
      await this.compliance.raise({
        kind: "VIP_ACCESS",
        severity: "MEDIUM",
        organizationId: patient.organizationId,
        userId: ctx.principal!.userId,
        patientId,
        details: { category, mode, basis: decision.basis, requestId: ctx.requestId },
      });
    }
    return decision;
  }

  /**
   * Break-the-glass (spec §3): reason code + free-text justification, time-boxed session,
   * immediate compliance alert, flagged audit event.
   */
  async breakTheGlass(patientId: string, reasonCode: BreakGlassReason, justification: string) {
    const ctx = RequestContextStore.require();
    const principal = ctx.principal!;
    const tenant = ctx.tenant!;
    if (!anyRoleHasPermission(tenant.roles, Permission.BREAK_GLASS)) {
      throw new AccessDeniedError("MISSING_PERMISSION", "Your role cannot use emergency access");
    }
    ctx.audit.patientId = patientId;
    const { decision, patient } = await this.decide(patientId, "CLINICAL", "read");
    if (decision.allow && decision.basis !== "BREAK_GLASS") {
      throw new AccessDeniedError("BREAK_GLASS_NOT_NEEDED", "You already have access to this record");
    }
    const labelsBlock = (patient.labels as SensitivityLabel[]).some(
      (l) => !DEFAULT_SENSITIVITY_RULES[l].breakGlassAllowed,
    );
    if (labelsBlock)
      throw new AccessDeniedError("LABEL_RESTRICTED", "Emergency access is not available for this record");

    const expiresAt = new Date(Date.now() + this.config.BREAK_GLASS_MINUTES * 60_000);
    const event = await this.db.tenant((tx: Tx) =>
      tx.breakGlassEvent.create({
        data: {
          organizationId: patient.organizationId,
          facilityId: tenant.facilityId,
          patientId,
          userId: principal.userId,
          reasonCode,
          justification,
          expiresAt,
        },
        select: { id: true, expiresAt: true, startedAt: true },
      }),
    );
    await this.compliance.raise({
      kind: "BREAK_GLASS",
      severity: "HIGH",
      organizationId: patient.organizationId,
      userId: principal.userId,
      patientId,
      breakGlassId: event.id,
      details: { reasonCode, facilityId: tenant.facilityId, expiresAt: event.expiresAt.toISOString() },
    });
    await this.audit.record({
      action: "BREAK_GLASS",
      outcome: "SUCCESS",
      patientId,
      resourceType: "BreakGlassEvent",
      resourceId: event.id,
      reason: reasonCode,
      flags: ["BREAK_GLASS_ACCESS", ...ctx.audit.flags],
      metadata: { expiresAt: event.expiresAt.toISOString() },
    });
    ctx.audit.handled = true;
    return event;
  }

  async endBreakGlass(patientId: string) {
    const ctx = RequestContextStore.require();
    ctx.audit.patientId = patientId;
    ctx.audit.flags.add("BREAK_GLASS_ACCESS");
    const res = await this.db.tenant((tx: Tx) =>
      tx.breakGlassEvent.updateMany({
        where: { patientId, userId: ctx.principal!.userId, endedAt: null, expiresAt: { gt: new Date() } },
        data: { endedAt: new Date() },
      }),
    );
    return { ended: res.count };
  }
}
