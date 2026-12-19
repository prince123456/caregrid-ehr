import { Injectable, type CallHandler, type ExecutionContext, type NestInterceptor } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Request } from "express";
import { from, mergeMap, type Observable } from "rxjs";
import { AUDIT_KEY, PUBLIC_KEY, type AuditSpec } from "../common/decorators.js";
import { RequestContextStore } from "../common/request-context.js";
import type { AuditAction } from "../generated/prisma/enums.js";
import { AuditService } from "./audit.service.js";

const METHOD_ACTION: Record<string, AuditAction> = {
  GET: "READ",
  HEAD: "READ",
  POST: "CREATE",
  PUT: "UPDATE",
  PATCH: "UPDATE",
  DELETE: "DELETE",
};

/**
 * Final step of the pipeline: every successful authenticated request is audited BEFORE the
 * response is released. If the audit write fails the request fails (fail closed), so PHI is never
 * served without a trail. Failures and denials are audited by AuditExceptionFilter.
 */
@Injectable()
export class AuditInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    private readonly audit: AuditService,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const handlers = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, handlers)) return next.handle();
    const spec = this.reflector.getAllAndOverride<AuditSpec>(AUDIT_KEY, handlers);
    const req = context.switchToHttp().getRequest<Request>();

    return next.handle().pipe(
      mergeMap((body) =>
        from(
          (async () => {
            const ctx = RequestContextStore.require();
            if (!ctx.audit.handled) {
              await this.audit.record({
                action: spec?.action ?? METHOD_ACTION[req.method] ?? "READ",
                outcome: "SUCCESS",
                resourceType: spec?.resourceType ?? context.getClass().name.replace(/Controller$/, ""),
                resourceId:
                  ctx.audit.resourceId ?? (typeof req.params.id === "string" ? req.params.id : null),
                patientId:
                  ctx.audit.patientId ??
                  (typeof req.params.patientId === "string" ? req.params.patientId : null),
                flags: [...ctx.audit.flags],
                metadata: { route: req.route?.path, ...ctx.audit.metadata },
              });
            }
            return body;
          })(),
        ),
      ),
    );
  }
}
