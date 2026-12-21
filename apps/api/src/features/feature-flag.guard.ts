import { Injectable, type CanActivate, type ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { FEATURE_KEY, PUBLIC_KEY } from "../common/decorators.js";
import { AccessDeniedError } from "../common/errors.js";
import { RequestContextStore } from "../common/request-context.js";
import { FeatureFlagService } from "./feature-flag.service.js";

/** Step 3 of the pipeline: the API rejects disabled features, not only the UI (spec §4). */
@Injectable()
export class FeatureFlagGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly flags: FeatureFlagService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const handlers = [context.getHandler(), context.getClass()];
    const keys = this.reflector.getAllAndOverride<string[]>(FEATURE_KEY, handlers);
    if (!keys || keys.length === 0) return true;
    const isPublic = this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, handlers);
    const c = RequestContextStore.require();
    // Public routes (patient visit links) resolve their own tenant and check flags in the service.
    if (isPublic && !c.tenant) return true;
    const effective = await this.flags.current();
    const off = keys.filter((k) => !effective[k]?.enabled);
    if (off.length > 0)
      throw new AccessDeniedError("FEATURE_DISABLED", "This feature is not enabled here", { features: off });
    return true;
  }
}
