import { BadRequestException, Injectable } from "@nestjs/common";
import { FlagSet, type FlagContext, type FlagScope } from "@caregrid/feature-flags";
import { RequestContextStore } from "../common/request-context.js";
import { AccessDeniedError } from "../common/errors.js";
import { PrismaService, type Tx } from "../database/prisma.service.js";
import { AuditService } from "../audit/audit.service.js";

const CACHE_MS = 5_000;

/**
 * Reads flag definitions + overrides (RLS-scoped to the caller's organization) and evaluates them
 * with the shared FlagSet, so the UI and API agree. Short cache; every write invalidates it.
 */
@Injectable()
export class FeatureFlagService {
  private cache = new Map<string, { at: number; set: FlagSet }>();

  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
  ) {}

  private async load(organizationId: string | null, platform: boolean): Promise<FlagSet> {
    const cacheKey = platform ? "platform" : (organizationId ?? "none");
    const hit = this.cache.get(cacheKey);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.set;
    const { defs, overrides } = await this.db.withContext({ organizationId, platform }, async (tx: Tx) => ({
      defs: await tx.featureFlag.findMany(),
      overrides: await tx.featureFlagOverride.findMany({ where: { revokedAt: null } }),
    }));
    const set = new FlagSet(defs, overrides);
    this.cache.set(cacheKey, { at: Date.now(), set });
    return set;
  }

  invalidate() {
    this.cache.clear();
  }

  async forContext(ctx: FlagContext) {
    return (await this.load(ctx.organizationId ?? null, false)).evaluateAll(ctx);
  }

  async isEnabled(key: string, ctx: FlagContext): Promise<boolean> {
    return (await this.load(ctx.organizationId ?? null, false)).evaluate(key, ctx).enabled;
  }

  /** Effective flags for the current request's context. */
  async current() {
    const c = RequestContextStore.require();
    return this.forContext({
      userId: c.principal?.userId,
      roles: c.tenant?.roles,
      organizationId: c.tenant?.organizationId,
      facilityId: c.tenant?.facilityId,
    });
  }

  async catalogue() {
    const c = RequestContextStore.require();
    const platform = c.tenant?.organizationId === null && c.principal?.isPlatformAdmin === true;
    return this.db.withContext(
      { organizationId: c.tenant?.organizationId ?? null, platform },
      async (tx: Tx) => ({
        flags: await tx.featureFlag.findMany({ orderBy: { key: "asc" } }),
        overrides: await tx.featureFlagOverride.findMany({
          where: { revokedAt: null },
          orderBy: { createdAt: "desc" },
        }),
      }),
    );
  }

  /**
   * Sets an override. Super Admin (platform scope) may set any scope; an org admin may only set
   * ORGANIZATION / FACILITY overrides inside their own organization.
   */
  async setOverride(input: {
    flagKey: string;
    scope: FlagScope;
    scopeId: string | null;
    enabled: boolean;
    reason: string;
  }) {
    const c = RequestContextStore.require();
    const platform = c.tenant?.organizationId === null && c.principal?.isPlatformAdmin === true;
    const orgId = c.tenant?.organizationId ?? null;
    if (!platform) {
      if (!orgId) throw new AccessDeniedError("TENANT_CONTEXT_REQUIRED", "Organization context required");
      if (input.scope === "ORGANIZATION" && input.scopeId !== orgId)
        throw new AccessDeniedError("OUT_OF_SCOPE", "You can only change your own organization");
      if (
        input.scope === "FACILITY" &&
        !(c.tenant?.affiliatedFacilityIds ?? []).includes(input.scopeId ?? "")
      ) {
        throw new AccessDeniedError("OUT_OF_SCOPE", "Facility is outside your organization");
      }
      if (!["ORGANIZATION", "FACILITY"].includes(input.scope))
        throw new AccessDeniedError(
          "OUT_OF_SCOPE",
          "Only Super Admin can set platform, role or user overrides",
        );
    }
    if (input.scope !== "PLATFORM" && !input.scopeId)
      throw new BadRequestException({
        code: "SCOPE_ID_REQUIRED",
        message: "scopeId is required for this scope",
      });

    const set = await this.load(orgId, platform);
    const result = await this.db.withContext(
      { userId: c.principal!.userId, organizationId: orgId, platform },
      async (tx: Tx) => {
        const flag = await tx.featureFlag.findUnique({ where: { key: input.flagKey } });
        if (!flag) throw new BadRequestException({ code: "UNKNOWN_FLAG", message: "Unknown feature flag" });
        const previous = await tx.featureFlagOverride.findFirst({
          where: { flagKey: input.flagKey, scope: input.scope, scopeId: input.scopeId, revokedAt: null },
        });
        if (previous)
          await tx.featureFlagOverride.update({
            where: { id: previous.id },
            data: { revokedAt: new Date() },
          });
        const row = await tx.featureFlagOverride.create({
          data: {
            flagKey: input.flagKey,
            scope: input.scope,
            scopeId: input.scopeId,
            organizationId:
              platform && (input.scope === "PLATFORM" || input.scope === "ROLE")
                ? null
                : (orgId ?? (input.scope === "ORGANIZATION" ? input.scopeId : null)),
            enabled: input.enabled,
            reason: input.reason,
            changedById: c.principal!.userId,
          },
        });
        return { row, previous };
      },
    );
    this.invalidate();
    const affected = input.enabled ? [] : set.descendants(input.flagKey);
    await this.audit.record({
      action: "ADMIN_CHANGE",
      outcome: "SUCCESS",
      resourceType: "FeatureFlagOverride",
      resourceId: result.row.id,
      reason: input.reason,
      metadata: {
        flag: input.flagKey,
        scope: input.scope,
        scopeId: input.scopeId,
        old: result.previous?.enabled ?? null,
        new: input.enabled,
        alsoDisables: affected,
      },
    });
    RequestContextStore.require().audit.handled = true;
    return { override: result.row, alsoDisables: affected };
  }

  /** Platform-wide kill switch (Super Admin only). Active telehealth rooms get a 60-second warning. */
  async setKill(flagKey: string, killed: boolean, reason: string) {
    const c = RequestContextStore.require();
    const row = await this.db.withContext({ userId: c.principal!.userId, platform: true }, (tx: Tx) =>
      tx.featureFlag.update({ where: { key: flagKey }, data: { killed } }),
    );
    this.invalidate();
    await this.audit.record({
      action: "ADMIN_CHANGE",
      outcome: "SUCCESS",
      organizationId: null,
      resourceType: "FeatureFlag",
      resourceId: flagKey,
      reason,
      metadata: { killed },
    });
    RequestContextStore.require().audit.handled = true;
    return row;
  }
}
