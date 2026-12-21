import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import { z } from "zod";
import { CLINICIAN_ROLES, findScheduleConflict, Permission, type Role } from "@caregrid/shared";
import { Audited, RequireFeature, RequirePermissions } from "../common/decorators.js";
import { AccessDeniedError } from "../common/errors.js";
import { RequestContextStore } from "../common/request-context.js";
import { ZodPipe } from "../common/zod-pipe.js";
import { PrismaService, type Tx } from "../database/prisma.service.js";
import { ConflictException, BadRequestException } from "@nestjs/common";

/** Minutes between in-person visits at different facilities. Configurable rule (not hard-coded per site). */
const TRAVEL_BUFFER_MINUTES = 30;

const RangeQuery = z.object({
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
  mine: z.enum(["true", "false"]).optional(),
});

const BookBody = z.object({
  patientId: z.uuid(),
  providerUserId: z.uuid(),
  facilityId: z.uuid(),
  startsAt: z.iso.datetime({ offset: true }),
  minutes: z.number().int().min(5).max(240).default(20),
  mode: z.enum(["IN_PERSON", "VIDEO", "AUDIO_ONLY"]),
  reason: z.string().trim().max(200).optional(),
});

const StatusBody = z.object({ status: z.enum(["ARRIVED", "CANCELLED", "NO_SHOW"]) });

@Controller()
@RequireFeature("module.scheduling")
export class SchedulingController {
  constructor(private readonly db: PrismaService) {}

  /** Clinicians in the active organization (for booking). */
  @Get("providers")
  @RequirePermissions(Permission.SCHEDULE_READ)
  @Audited({ action: "READ", resourceType: "Provider" })
  async providers() {
    const rows = await this.db.tenant((tx: Tx) =>
      tx.roleAssignment.findMany({
        where: { revokedAt: null, role: { in: [...CLINICIAN_ROLES] as Role[] } },
        select: {
          role: true,
          facilityId: true,
          user: { select: { id: true, displayName: true, status: true } },
        },
      }),
    );
    const byUser = new Map<
      string,
      { id: string; displayName: string; roles: string[]; facilityIds: (string | null)[] }
    >();
    for (const r of rows) {
      if (r.user.status !== "ACTIVE") continue;
      const e = byUser.get(r.user.id) ?? {
        id: r.user.id,
        displayName: r.user.displayName,
        roles: [],
        facilityIds: [],
      };
      if (!e.roles.includes(r.role)) e.roles.push(r.role);
      e.facilityIds.push(r.facilityId);
      byUser.set(r.user.id, e);
    }
    return [...byUser.values()].sort((a, b) => a.displayName.localeCompare(b.displayName));
  }

  @Get("facilities")
  @RequirePermissions(Permission.FACILITY_READ)
  @Audited({ action: "READ", resourceType: "Facility" })
  facilities() {
    return this.db.tenant((tx: Tx) =>
      tx.facility.findMany({
        where: { deletedAt: null },
        orderBy: { name: "asc" },
        select: { id: true, name: true, type: true, state: true, city: true, timeZone: true },
      }),
    );
  }

  /** Appointments in range: the active facility (or all, at org scope), or only mine. */
  @Get("appointments")
  @RequirePermissions(Permission.SCHEDULE_READ)
  @Audited({ action: "READ", resourceType: "Appointment" })
  async list(@Query(new ZodPipe(RangeQuery)) q: z.infer<typeof RangeQuery>) {
    const ctx = RequestContextStore.require();
    const from = q.from ? new Date(q.from) : startOfDay(new Date());
    const to = q.to ? new Date(q.to) : new Date(from.getTime() + 7 * 86_400_000);
    const rows = await this.db.tenant((tx: Tx) =>
      tx.appointment.findMany({
        where: {
          startsAt: { gte: from, lt: to },
          ...(ctx.tenant!.facilityId ? { facilityId: ctx.tenant!.facilityId } : {}),
          ...(q.mine === "true" ? { providerUserId: ctx.principal!.userId } : {}),
        },
        orderBy: { startsAt: "asc" },
        take: 500,
        select: {
          id: true,
          startsAt: true,
          endsAt: true,
          mode: true,
          status: true,
          reason: true,
          facilityId: true,
          providerUserId: true,
          patient: { select: { id: true, givenName: true, familyName: true, mrn: true, labels: true } },
          encounter: { select: { id: true, status: true } },
        },
      }),
    );
    ctx.audit.metadata.resultCount = rows.length;
    return rows.map(({ patient, ...a }) => ({
      ...a,
      patient: {
        id: patient.id,
        mrn: patient.mrn,
        displayName: patient.labels.length
          ? "Restricted record"
          : `${patient.familyName}, ${patient.givenName}`,
      },
    }));
  }

  /**
   * Books a visit. Rejects double-booking across every location (even other organizations, via a
   * function that returns only busy windows) and enforces the travel buffer for in-person visits.
   * Booking creates an APPOINTMENT care relationship so the provider can open the chart.
   */
  @Post("appointments")
  @RequirePermissions(Permission.SCHEDULE_MANAGE)
  @Audited({ action: "CREATE", resourceType: "Appointment" })
  async book(@Body(new ZodPipe(BookBody)) body: z.infer<typeof BookBody>) {
    const ctx = RequestContextStore.require();
    const orgId = ctx.tenant!.organizationId!;
    const startsAt = new Date(body.startsAt);
    const endsAt = new Date(startsAt.getTime() + body.minutes * 60_000);
    ctx.audit.patientId = body.patientId;
    if (!ctx.tenant!.affiliatedFacilityIds.includes(body.facilityId))
      throw new AccessDeniedError("NOT_AFFILIATED", "You cannot book at that facility");
    const appt = await this.db.tenant(async (tx: Tx) => {
      const [patient, facility, provider] = await Promise.all([
        tx.patient.findFirst({ where: { id: body.patientId, deletedAt: null }, select: { id: true } }),
        tx.facility.findFirst({ where: { id: body.facilityId, deletedAt: null }, select: { id: true } }),
        tx.roleAssignment.findFirst({
          where: {
            userId: body.providerUserId,
            revokedAt: null,
            role: { in: [...CLINICIAN_ROLES] as Role[] },
            OR: [{ facilityId: null }, { facilityId: body.facilityId }],
          },
          select: { id: true },
        }),
      ]);
      if (!patient || !facility)
        throw new BadRequestException({
          code: "INVALID_REFERENCE",
          message: "Patient or facility not found",
        });
      if (!provider)
        throw new AccessDeniedError(
          "PROVIDER_NOT_AT_FACILITY",
          "That clinician does not work at this facility",
        );

      const pad = (TRAVEL_BUFFER_MINUTES + 1) * 60_000;
      const busy = await tx.$queryRaw<
        Array<{
          starts_at: Date;
          ends_at: Date;
          facility_id: string;
          mode: "IN_PERSON" | "VIDEO" | "AUDIO_ONLY";
          appointment_id: string;
        }>
      >`
        SELECT * FROM provider_busy_windows(${body.providerUserId}::uuid, ${new Date(startsAt.getTime() - pad)}, ${new Date(endsAt.getTime() + pad)})`;
      const conflict = findScheduleConflict(
        { startsAt, endsAt, facilityId: body.facilityId, mode: body.mode },
        busy.map((b) => ({
          startsAt: b.starts_at,
          endsAt: b.ends_at,
          facilityId: b.facility_id,
          mode: b.mode,
          id: b.appointment_id,
        })),
        TRAVEL_BUFFER_MINUTES,
      );
      if (conflict) {
        throw new ConflictException({
          code: conflict.reason === "OVERLAP" ? "PROVIDER_DOUBLE_BOOKED" : "TRAVEL_BUFFER",
          message:
            conflict.reason === "OVERLAP"
              ? "The provider already has a visit at that time"
              : `The provider needs ${conflict.requiredMinutes} minutes to travel between locations`,
          conflictStartsAt: conflict.with.startsAt,
          conflictEndsAt: conflict.with.endsAt,
        });
      }
      const created = await tx.appointment.create({
        data: {
          organizationId: orgId,
          facilityId: body.facilityId,
          patientId: body.patientId,
          providerUserId: body.providerUserId,
          startsAt,
          endsAt,
          mode: body.mode,
          reason: body.reason,
          createdById: ctx.principal!.userId,
        },
        select: { id: true, startsAt: true, endsAt: true, mode: true, status: true },
      });
      await tx.careRelationship.create({
        data: {
          organizationId: orgId,
          facilityId: body.facilityId,
          patientId: body.patientId,
          userId: body.providerUserId,
          kind: "APPOINTMENT",
          endsAt: new Date(endsAt.getTime() + 30 * 86_400_000),
          createdById: ctx.principal!.userId,
        },
      });
      return created;
    });
    ctx.audit.resourceId = appt.id;
    return appt;
  }

  @Patch("appointments/:id")
  @RequirePermissions(Permission.SCHEDULE_MANAGE)
  @Audited({ action: "UPDATE", resourceType: "Appointment" })
  async setStatus(
    @Param("id", new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(StatusBody)) body: z.infer<typeof StatusBody>,
  ) {
    const ctx = RequestContextStore.require();
    ctx.audit.resourceId = id;
    return this.db.tenant(async (tx: Tx) => {
      const a = await tx.appointment.findFirst({ where: { id }, select: { patientId: true, status: true } });
      if (!a) throw new BadRequestException({ code: "NOT_FOUND", message: "Appointment not found" });
      ctx.audit.patientId = a.patientId;
      if (["COMPLETED", "IN_PROGRESS"].includes(a.status))
        throw new ConflictException({
          code: "APPOINTMENT_STARTED",
          message: "The visit has already started",
        });
      return tx.appointment.update({
        where: { id },
        data: { status: body.status },
        select: { id: true, status: true },
      });
    });
  }
}

function startOfDay(d: Date) {
  const x = new Date(d);
  x.setUTCHours(0, 0, 0, 0);
  return x;
}
