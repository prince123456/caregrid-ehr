import { BadRequestException, Injectable, type CanActivate, type ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Request } from "express";
import { isRole, Role } from "@caregrid/shared";
import { PUBLIC_KEY, TENANT_KEY, type TenantRequirement } from "../common/decorators.js";
import { AccessDeniedError, AuthRequiredError } from "../common/errors.js";
import { RequestContextStore, type TenantScope } from "../common/request-context.js";
import { PrismaService } from "../database/prisma.service.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function headerUuid(req: Request, name: string): string | null {
  const v = req.headers[name];
  if (v === undefined) return null;
  if (typeof v !== "string" || !UUID.test(v))
    throw new BadRequestException({ code: "INVALID_CONTEXT_HEADER", message: `${name} must be a UUID` });
  return v.toLowerCase();
}

/**
 * Step 2: which tenant is this request acting in? Reads X-Organization-Id / X-Facility-Id (the
 * facility switcher), verifies the user really holds roles there and resolves those roles. The
 * resulting scope drives both the RBAC/ABAC checks and the database RLS settings.
 */
@Injectable()
export class TenantGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly db: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const handlers = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, handlers)) return true;
    const requirement =
      this.reflector.getAllAndOverride<TenantRequirement>(TENANT_KEY, handlers) ?? "organization";
    const ctx = RequestContextStore.require();
    const principal = ctx.principal!;
    const req = context.switchToHttp().getRequest<Request>();

    if (requirement === "none") {
      ctx.tenant = { organizationId: null, facilityId: null, roles: [], affiliatedFacilityIds: [] };
      return true;
    }

    let orgId = headerUuid(req, "x-organization-id");
    const facilityId = headerUuid(req, "x-facility-id");

    const assignments = await this.db.withContext({ userId: principal.userId }, (tx) =>
      tx.roleAssignment.findMany({
        where: { userId: principal.userId, revokedAt: null },
        select: { organizationId: true, facilityId: true, role: true },
      }),
    );

    if (!orgId) {
      if (requirement === "platform-or-organization" && principal.isPlatformAdmin) {
        ctx.tenant = {
          organizationId: null,
          facilityId: null,
          roles: [Role.SUPER_ADMIN],
          affiliatedFacilityIds: [],
        };
        return true;
      }
      const orgs = [...new Set(assignments.map((a) => a.organizationId))];
      if (orgs.length !== 1) {
        throw new BadRequestException({
          code: "TENANT_CONTEXT_REQUIRED",
          message: "Select an organization (X-Organization-Id)",
        });
      }
      orgId = orgs[0]!;
    }

    const inOrg = assignments.filter((a) => a.organizationId === orgId);
    const facilities = await this.db.withContext({ userId: principal.userId, organizationId: orgId }, (tx) =>
      tx.facility.findMany({
        where: { organizationId: orgId!, deletedAt: null },
        select: { id: true, idleTimeoutMinutes: true },
      }),
    );
    const facilityIds = new Set(facilities.map((f) => f.id));

    let roles: Role[];
    let affiliated: string[];
    if (inOrg.length === 0 && principal.isPlatformAdmin) {
      // Super Admin entering an organization: no PHI permissions; PHI requires break-the-glass.
      roles = [Role.SUPER_ADMIN];
      affiliated = [];
      ctx.audit.flags.add("PLATFORM_ADMIN_IN_TENANT");
    } else {
      if (inOrg.length === 0)
        throw new AccessDeniedError("NOT_A_MEMBER", "You do not have access to this organization");
      const orgWide = inOrg.filter((a) => a.facilityId === null);
      affiliated = orgWide.length > 0 ? [...facilityIds] : [...new Set(inOrg.map((a) => a.facilityId!))];
      let activeFacility = facilityId;
      if (!activeFacility && orgWide.length === 0 && affiliated.length === 1) activeFacility = affiliated[0]!;
      if (activeFacility) {
        if (!facilityIds.has(activeFacility))
          throw new AccessDeniedError(
            "FACILITY_NOT_IN_ORGANIZATION",
            "Facility does not belong to this organization",
          );
        const here = inOrg.filter((a) => a.facilityId === null || a.facilityId === activeFacility);
        if (here.length === 0)
          throw new AccessDeniedError("NOT_AFFILIATED", "You are not affiliated with this facility");
        roles = [...new Set(here.map((a) => a.role).filter(isRole))];
      } else if (orgWide.length > 0) {
        roles = [...new Set(orgWide.map((a) => a.role).filter(isRole))];
      } else {
        throw new BadRequestException({
          code: "FACILITY_CONTEXT_REQUIRED",
          message: "Select a facility (X-Facility-Id)",
        });
      }
      ctx.tenant = this.scope(orgId, activeFacility, roles, affiliated);
      this.enforceFacilityIdleTimeout(
        principal.idleSeconds,
        facilities.find((f) => f.id === activeFacility)?.idleTimeoutMinutes,
      );
      return true;
    }

    if (facilityId && !facilityIds.has(facilityId))
      throw new AccessDeniedError(
        "FACILITY_NOT_IN_ORGANIZATION",
        "Facility does not belong to this organization",
      );
    ctx.tenant = this.scope(orgId, facilityId, roles, affiliated);
    return true;
  }

  private scope(
    organizationId: string,
    facilityId: string | null,
    roles: Role[],
    affiliatedFacilityIds: string[],
  ): TenantScope {
    return { organizationId, facilityId, roles, affiliatedFacilityIds };
  }

  /** Facilities may set a stricter idle timeout than the platform default (spec §6). */
  private enforceFacilityIdleTimeout(idleSeconds: number, facilityMinutes: number | null | undefined) {
    if (facilityMinutes && idleSeconds > facilityMinutes * 60) {
      throw new AuthRequiredError("SESSION_IDLE_TIMEOUT", "Session timed out due to inactivity");
    }
  }
}
