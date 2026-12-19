import { Injectable, type CanActivate, type ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Request } from "express";
import { PUBLIC_KEY } from "../common/decorators.js";
import { AuthRequiredError } from "../common/errors.js";
import { RequestContextStore } from "../common/request-context.js";
import { SessionService } from "./session.service.js";

/** Step 1 of the shared pipeline: who is calling? (auth → tenant → feature flag → permission → audit) */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly sessions: SessionService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const req = context.switchToHttp().getRequest<Request>();
    const header = req.headers.authorization;
    if (!header || !header.startsWith("Bearer ")) throw new AuthRequiredError("AUTH_REQUIRED");
    const principal = await this.sessions.authenticate(header.slice(7).trim());
    // Defense in depth: staff sessions must have completed MFA, whatever issued them.
    if (principal.kind === "STAFF" && !principal.mfaVerified) throw new AuthRequiredError("MFA_REQUIRED");
    RequestContextStore.require().principal = principal;
    return true;
  }
}
