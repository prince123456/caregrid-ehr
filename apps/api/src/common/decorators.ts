import { SetMetadata } from "@nestjs/common";
import type { Permission } from "@caregrid/shared";
import type { AuditAction } from "../generated/prisma/enums.js";

export const PUBLIC_KEY = "caregrid:public";
/** Route needs no authentication (health checks, login). Still audited when it touches identity. */
export const Public = () => SetMetadata(PUBLIC_KEY, true);

export const TENANT_KEY = "caregrid:tenant";
export type TenantRequirement = "organization" | "platform-or-organization" | "none";
/**
 * What tenant scope the route needs. Default "organization": an X-Organization-Id context is
 * mandatory. "platform-or-organization": Super Admin may call it at platform scope. "none": only
 * user-level data (own sessions, own MFA, list own contexts).
 */
export const TenantScoped = (req: TenantRequirement) => SetMetadata(TENANT_KEY, req);

export const PERMISSIONS_KEY = "caregrid:permissions";
/** RBAC: the user needs ALL of these permissions in the active context. */
export const RequirePermissions = (...permissions: Permission[]) => SetMetadata(PERMISSIONS_KEY, permissions);

export const AUDIT_KEY = "caregrid:audit";
export interface AuditSpec {
  action: AuditAction;
  resourceType: string;
}
/** Overrides the audit action/resource derived from the HTTP method and controller. */
export const Audited = (spec: AuditSpec) => SetMetadata(AUDIT_KEY, spec);

export const FEATURE_KEY = "caregrid:feature";
/** The route belongs to a feature; the FeatureFlagGuard rejects it with 403 FEATURE_DISABLED when off. */
export const RequireFeature = (...keys: string[]) => SetMetadata(FEATURE_KEY, keys);
