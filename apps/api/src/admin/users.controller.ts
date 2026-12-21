import { randomBytes, randomUUID } from "node:crypto";
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
} from "@nestjs/common";
import { z } from "zod";
import { checkPasswordPolicy, hashPassword, isRole, Permission, Role } from "@caregrid/shared";
import { APP_CONFIG, type AppConfig } from "../config/config.js";
import { Audited, RequirePermissions, TenantScoped } from "../common/decorators.js";
import { AccessDeniedError } from "../common/errors.js";
import { RequestContextStore } from "../common/request-context.js";
import { ZodPipe } from "../common/zod-pipe.js";
import { PrismaService, type Tx } from "../database/prisma.service.js";

const CreateUser = z.object({
  email: z.email().max(200),
  displayName: z.string().trim().min(2).max(100),
  role: z.string().refine(isRole, "Unknown role"),
  facilityId: z.uuid().nullable().default(null),
  temporaryPassword: z.string().min(12).max(256).optional(),
});
const AddRole = z.object({
  role: z.string().refine(isRole, "Unknown role"),
  facilityId: z.uuid().nullable().default(null),
});

/** Roles an admin may hand out. Nobody grants SUPER_ADMIN through the API; only Super Admin creates org admins. */
function grantable(roles: readonly Role[], platform: boolean): Set<Role> {
  const all = Object.values(Role).filter(
    (r) => r !== Role.SUPER_ADMIN && r !== Role.PATIENT && r !== Role.PROXY && r !== Role.INTERPRETER,
  );
  if (platform || roles.includes(Role.ORG_ADMIN)) return new Set(all);
  if (roles.includes(Role.FACILITY_ADMIN))
    return new Set(all.filter((r) => r !== Role.ORG_ADMIN && r !== Role.COMPLIANCE_OFFICER));
  return new Set();
}

/**
 * Workforce management for org/facility admins: list members, create staff accounts (they must
 * enrol MFA at first sign-in), grant and revoke roles. Every change is an ADMIN_CHANGE audit event.
 */
@Controller("admin/users")
export class UsersController {
  constructor(
    private readonly db: PrismaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Get()
  @RequirePermissions(Permission.USER_MANAGE)
  @Audited({ action: "READ", resourceType: "User" })
  async list() {
    const rows = await this.db.tenant((tx: Tx) =>
      tx.roleAssignment.findMany({
        where: { revokedAt: null },
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          role: true,
          facilityId: true,
          user: { select: { id: true, email: true, displayName: true, status: true, lastLoginAt: true } },
        },
      }),
    );
    const users = new Map<
      string,
      {
        id: string;
        email: string;
        displayName: string;
        status: string;
        lastLoginAt: Date | null;
        roles: Array<{ assignmentId: string; role: string; facilityId: string | null }>;
      }
    >();
    for (const r of rows) {
      const u = users.get(r.user.id) ?? { ...r.user, roles: [] };
      u.roles.push({ assignmentId: r.id, role: r.role, facilityId: r.facilityId });
      users.set(r.user.id, u);
    }
    return [...users.values()].sort((a, b) => a.displayName.localeCompare(b.displayName));
  }

  private checkGrant(role: Role, facilityId: string | null) {
    const t = RequestContextStore.require().tenant!;
    if (!grantable(t.roles, false).has(role))
      throw new AccessDeniedError("CANNOT_GRANT_ROLE", "You cannot grant that role");
    if (!t.roles.includes(Role.ORG_ADMIN)) {
      if (!facilityId || !t.affiliatedFacilityIds.includes(facilityId))
        throw new AccessDeniedError("OUT_OF_SCOPE", "Facility admins can only grant roles at their facility");
    }
  }

  @Post()
  @RequirePermissions(Permission.USER_MANAGE)
  @Audited({ action: "ADMIN_CHANGE", resourceType: "User" })
  async create(@Body(new ZodPipe(CreateUser)) body: z.infer<typeof CreateUser>) {
    const ctx = RequestContextStore.require();
    const role = body.role as Role;
    this.checkGrant(role, body.facilityId);
    const temp =
      body.temporaryPassword ??
      `Tmp-${randomBytes(9).toString("base64url")}-${randomBytes(3).toString("hex")}`;
    const policy = checkPasswordPolicy(temp, [body.email, body.displayName]);
    if (!policy.ok)
      throw new BadRequestException({ code: "WEAK_PASSWORD", message: policy.problems.join(" ") });
    const passwordHash = await hashPassword(temp, { N: this.config.PASSWORD_SCRYPT_N, r: 8, p: 1 });
    const email = body.email.trim().toLowerCase();
    const orgId = ctx.tenant!.organizationId!;
    const id = randomUUID();
    // The new user is only visible to this organization once the role exists, so insert without RETURNING.
    const user = await this.db
      .tenant(async (tx: Tx) => {
        await tx.user.createMany({ data: [{ id, email, displayName: body.displayName, passwordHash }] });
        await tx.roleAssignment.createMany({
          data: [
            {
              userId: id,
              organizationId: orgId,
              facilityId: body.facilityId,
              role,
              grantedById: ctx.principal!.userId,
            },
          ],
        });
        return { id, email, displayName: body.displayName };
      })
      .catch((err: { code?: string }) => {
        if (err.code === "P2002")
          throw new ConflictException({
            code: "EMAIL_IN_USE",
            message: "An account with that email already exists",
          });
        throw err;
      });
    ctx.audit.resourceId = user.id;
    ctx.audit.metadata.role = role;
    // Shown once to the admin; the user must enrol MFA and should change it at first sign-in.
    return { ...user, role, temporaryPassword: temp, mfaEnrollmentRequired: true };
  }

  @Post(":id/roles")
  @RequirePermissions(Permission.USER_MANAGE)
  @Audited({ action: "ADMIN_CHANGE", resourceType: "RoleAssignment" })
  async addRole(
    @Param("id", new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(AddRole)) body: z.infer<typeof AddRole>,
  ) {
    const ctx = RequestContextStore.require();
    this.checkGrant(body.role as Role, body.facilityId);
    ctx.audit.metadata.role = body.role;
    return this.db.tenant(async (tx: Tx) => {
      const member = await tx.roleAssignment.findFirst({ where: { userId: id }, select: { id: true } });
      if (!member)
        throw new BadRequestException({
          code: "NOT_A_MEMBER",
          message: "That user is not in this organization",
        });
      return tx.roleAssignment.create({
        data: {
          userId: id,
          organizationId: ctx.tenant!.organizationId!,
          facilityId: body.facilityId,
          role: body.role as Role,
          grantedById: ctx.principal!.userId,
        },
        select: { id: true, role: true, facilityId: true },
      });
    });
  }

  @Post(":id/roles/:assignmentId/revoke")
  @RequirePermissions(Permission.USER_MANAGE)
  @Audited({ action: "ADMIN_CHANGE", resourceType: "RoleAssignment" })
  async revoke(
    @Param("id", new ParseUUIDPipe()) id: string,
    @Param("assignmentId", new ParseUUIDPipe()) assignmentId: string,
  ) {
    const ctx = RequestContextStore.require();
    if (id === ctx.principal!.userId)
      throw new AccessDeniedError("SELF_REVOKE", "You cannot remove your own roles");
    return this.db.tenant(async (tx: Tx) => {
      const a = await tx.roleAssignment.findFirst({
        where: { id: assignmentId, userId: id, revokedAt: null },
      });
      if (!a) throw new BadRequestException({ code: "NOT_FOUND", message: "Role assignment not found" });
      this.checkGrant(a.role as Role, a.facilityId);
      return tx.roleAssignment.update({
        where: { id: assignmentId },
        data: { revokedAt: new Date() },
        select: { id: true, revokedAt: true },
      });
    });
  }
}

const CreateOrg = z.object({
  name: z.string().trim().min(2).max(200),
  taxId: z
    .string()
    .trim()
    .regex(/^\d{2}-\d{7}$/, "Use the EIN format 12-3456789"),
  planTier: z.enum(["ESSENTIALS", "PROFESSIONAL", "ENTERPRISE"]).default("ESSENTIALS"),
  facility: z.object({
    name: z.string().trim().min(2).max(200),
    type: z.enum(["HOSPITAL", "CLINIC", "URGENT_CARE", "LAB", "VIRTUAL_CLINIC"]),
    state: z.string().trim().length(2).toUpperCase(),
    timeZone: z.string().default("America/Chicago"),
  }),
  admin: z.object({ email: z.email(), displayName: z.string().trim().min(2).max(100) }),
});

/** Super Admin console: platform summary and tenant onboarding (organization + first facility + org admin). */
@Controller("admin/platform")
export class PlatformController {
  constructor(
    private readonly db: PrismaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  private requirePlatform() {
    const ctx = RequestContextStore.require();
    if (ctx.tenant?.organizationId !== null || !ctx.principal?.isPlatformAdmin)
      throw new AccessDeniedError("PLATFORM_SCOPE_REQUIRED", "Switch to platform scope");
    return ctx;
  }

  @Get("summary")
  @TenantScoped("platform-or-organization")
  @RequirePermissions(Permission.PLATFORM_MANAGE)
  @Audited({ action: "READ", resourceType: "PlatformSummary" })
  summary() {
    this.requirePlatform();
    return this.db.tenant(async (tx: Tx) => ({
      organizations: await tx.organization.count({ where: { deletedAt: null } }),
      facilities: await tx.facility.count({ where: { deletedAt: null } }),
      users: await tx.user.count(),
      baaMissing: await tx.organization.count({ where: { deletedAt: null, baaOnFile: false } }),
      // Counts only (no PHI) through a definer function would be next; RLS hides PHI tables at platform scope.
    }));
  }

  @Post("organizations")
  @TenantScoped("platform-or-organization")
  @RequirePermissions(Permission.PLATFORM_MANAGE)
  @Audited({ action: "ADMIN_CHANGE", resourceType: "Organization" })
  async onboard(@Body(new ZodPipe(CreateOrg)) body: z.infer<typeof CreateOrg>) {
    const ctx = this.requirePlatform();
    const temp = `Tmp-${randomBytes(9).toString("base64url")}-${randomBytes(3).toString("hex")}`;
    const passwordHash = await hashPassword(temp, { N: this.config.PASSWORD_SCRYPT_N, r: 8, p: 1 });
    const email = body.admin.email.trim().toLowerCase();
    const result = await this.db.tenant(async (tx: Tx) => {
      const exists = await tx.user.findFirst({ where: { email }, select: { id: true } });
      if (exists)
        throw new ConflictException({
          code: "EMAIL_IN_USE",
          message: "An account with that email already exists",
        });
      const org = await tx.organization.create({
        data: { name: body.name, taxId: body.taxId, planTier: body.planTier },
        select: { id: true, name: true },
      });
      const facility = await tx.facility.create({
        data: {
          organizationId: org.id,
          name: body.facility.name,
          type: body.facility.type,
          state: body.facility.state,
          timeZone: body.facility.timeZone,
          placeOfServiceCode:
            body.facility.type === "HOSPITAL" ? "22" : body.facility.type === "VIRTUAL_CLINIC" ? "02" : "11",
        },
        select: { id: true, name: true },
      });
      const admin = await tx.user.create({
        data: { email, displayName: body.admin.displayName, passwordHash },
        select: { id: true, email: true },
      });
      await tx.roleAssignment.create({
        data: {
          userId: admin.id,
          organizationId: org.id,
          role: "ORG_ADMIN",
          grantedById: ctx.principal!.userId,
        },
      });
      return { org, facility, admin };
    });
    ctx.audit.resourceId = result.org.id;
    return {
      ...result,
      adminTemporaryPassword: temp,
      baaRequired: "Sign a BAA with this organization before any real patient data is entered.",
    };
  }
}
