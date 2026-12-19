import { Controller, Get } from "@nestjs/common";
import { Permission } from "@caregrid/shared";
import { Audited, RequirePermissions, TenantScoped } from "../common/decorators.js";
import { PrismaService, type Tx } from "../database/prisma.service.js";

/**
 * Organization directory. At platform scope Super Admin sees every organization (no PHI lives
 * here); inside an organization context RLS narrows it to that organization. Full CRUD for orgs,
 * facilities and BAAs arrives with the Super Admin console in Phase 2/3.
 */
@Controller("admin/organizations")
export class OrganizationsController {
  constructor(private readonly db: PrismaService) {}

  @Get()
  @TenantScoped("platform-or-organization")
  @RequirePermissions(Permission.ORG_READ)
  @Audited({ action: "READ", resourceType: "Organization" })
  list() {
    return this.db.tenant((tx: Tx) =>
      tx.organization.findMany({
        where: { deletedAt: null },
        select: {
          id: true,
          name: true,
          planTier: true,
          baaOnFile: true,
          status: true,
          facilities: {
            where: { deletedAt: null },
            select: { id: true, name: true, type: true, state: true },
          },
        },
        orderBy: { name: "asc" },
      }),
    );
  }
}
