import { Catch, HttpException, HttpStatus, type ArgumentsHost, type ExceptionFilter } from "@nestjs/common";
import type { Request, Response } from "express";
import { createLogger } from "@caregrid/shared";
import { AuditService } from "../audit/audit.service.js";
import { RequestContextStore } from "./request-context.js";

const log = createLogger({ name: "http" });

/**
 * PHI-safe error responses (no stack traces, no echoed input) plus auditing of every denied or
 * failed request made with credentials, including denials raised by guards.
 */
@Catch()
export class AuditExceptionFilter implements ExceptionFilter {
  constructor(private readonly audit: AuditService) {}

  async catch(exception: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();
    const ctx = RequestContextStore.get();
    const status =
      exception instanceof HttpException ? exception.getStatus() : HttpStatus.INTERNAL_SERVER_ERROR;
    const raw = exception instanceof HttpException ? exception.getResponse() : null;
    const body =
      status >= 500
        ? { code: "INTERNAL_ERROR", message: "An unexpected error occurred" }
        : typeof raw === "object" && raw !== null
          ? raw
          : { code: "ERROR", message: String(raw ?? "Request failed") };
    const code =
      typeof (body as { code?: unknown }).code === "string"
        ? (body as { code: string }).code
        : `HTTP_${status}`;

    if (status >= 500)
      log.error({ err: exception, requestId: ctx?.requestId, url: req.originalUrl }, "request failed");

    const shouldAudit =
      status === 401 || status === 403 || (ctx?.principal !== undefined && !ctx.audit.handled);
    if (shouldAudit && ctx) {
      try {
        await this.audit.record({
          action: status === 401 || status === 403 ? "ACCESS_DENIED" : "READ",
          outcome: status === 401 || status === 403 ? "DENIED" : "ERROR",
          reason: code,
          resourceType: "HttpRoute",
          patientId:
            ctx.audit.patientId ??
            (typeof req.params?.patientId === "string" && /^[0-9a-f-]{36}$/i.test(req.params.patientId)
              ? req.params.patientId
              : null),
          flags: [...ctx.audit.flags],
          metadata: { method: req.method, route: req.route?.path ?? null, status },
        });
      } catch (err) {
        log.error({ err, requestId: ctx.requestId }, "failed to audit a failed request");
      }
    }
    if (!res.headersSent) res.status(status).json({ ...(body as object), requestId: ctx?.requestId });
  }
}
