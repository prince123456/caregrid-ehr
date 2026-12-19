import {
  Injectable,
  InternalServerErrorException,
  type CanActivate,
  type ExecutionContext,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { anyRoleHasPermission, type Permission } from "@caregrid/shared";
import { PERMISSIONS_KEY, PUBLIC_KEY, TENANT_KEY, type TenantRequirement } from "../common/decorators.js";
import { AccessDeniedError } from "../common/errors.js";
import { RequestContextStore } from "../common/request-context.js";

/**
 * Step 4 (after the feature-flag guard added in Phase 2): RBAC. Fails closed: a tenant-scoped
 * route that forgot to declare its permissions is rejected, not opened.
 */
@Injectable()
export class PermissionGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const handlers = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, handlers)) return true;
    const requirement =
      this.reflector.getAllAndOverride<TenantRequirement>(TENANT_KEY, handlers) ?? "organization";
    const required = this.reflector.getAllAndOverride<Permission[]>(PERMISSIONS_KEY, handlers);
    if (requirement === "none" && !required) return true;
    if (!required || required.length === 0) {
      throw new InternalServerErrorException({
        code: "ROUTE_MISSING_PERMISSIONS",
        message: "Route is not configured with permissions",
      });
    }
    const roles = RequestContextStore.require().tenant?.roles ?? [];
    const missing = required.filter((p) => !anyRoleHasPermission(roles, p));
    if (missing.length > 0) {
      throw new AccessDeniedError("MISSING_PERMISSION", "Your role does not allow this action", { missing });
    }
    return true;
  }
}
