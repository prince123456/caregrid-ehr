import { Body, Controller, Get, HttpCode, Param, Post, Put } from "@nestjs/common";
import { z } from "zod";
import { Permission } from "@caregrid/shared";
import { Audited, RequirePermissions, TenantScoped } from "../common/decorators.js";
import { ZodPipe } from "../common/zod-pipe.js";
import { FeatureFlagService } from "./feature-flag.service.js";

const OverrideBody = z.object({
  scope: z.enum(["PLATFORM", "ORGANIZATION", "FACILITY", "ROLE", "USER"]),
  scopeId: z.string().max(64).nullable().default(null),
  enabled: z.boolean(),
  reason: z.string().trim().min(5).max(500),
});
const KillBody = z.object({ killed: z.boolean(), reason: z.string().trim().min(5).max(500) });

@Controller()
export class FeaturesController {
  constructor(private readonly flags: FeatureFlagService) {}

  /** Effective flags for the caller's current context (the UI hides features from this). */
  @Get("me/features")
  @TenantScoped("platform-or-organization")
  @RequirePermissions(Permission.SELF_SESSIONS_MANAGE)
  @Audited({ action: "READ", resourceType: "FeatureFlags" })
  mine() {
    return this.flags.current();
  }

  @Get("admin/feature-flags")
  @TenantScoped("platform-or-organization")
  @RequirePermissions(Permission.FACILITY_MANAGE)
  @Audited({ action: "READ", resourceType: "FeatureFlag" })
  catalogue() {
    return this.flags.catalogue();
  }

  @Put("admin/feature-flags/:key/override")
  @TenantScoped("platform-or-organization")
  @RequirePermissions(Permission.FACILITY_MANAGE)
  @Audited({ action: "ADMIN_CHANGE", resourceType: "FeatureFlagOverride" })
  setOverride(
    @Param("key") key: string,
    @Body(new ZodPipe(OverrideBody)) body: z.infer<typeof OverrideBody>,
  ) {
    return this.flags.setOverride({ flagKey: key, ...body });
  }

  @Post("admin/feature-flags/:key/kill")
  @HttpCode(200)
  @TenantScoped("platform-or-organization")
  @RequirePermissions(Permission.PLATFORM_MANAGE)
  @Audited({ action: "ADMIN_CHANGE", resourceType: "FeatureFlag" })
  kill(@Param("key") key: string, @Body(new ZodPipe(KillBody)) body: z.infer<typeof KillBody>) {
    return this.flags.setKill(key, body.killed, body.reason);
  }
}
