import { randomUUID } from "node:crypto";
import { BadRequestException, Injectable, type NestMiddleware } from "@nestjs/common";
import type { NextFunction, Request, Response } from "express";
import { isPhiKey } from "@caregrid/shared";
import { RequestContextStore } from "./request-context.js";

const REQUEST_ID = /^[A-Za-z0-9-]{8,64}$/;

/** Opens the per-request context and rejects PHI in query strings (spec §6: no PHI in URLs). */
@Injectable()
export class RequestContextMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction) {
    const incoming = req.headers["x-request-id"];
    const requestId = typeof incoming === "string" && REQUEST_ID.test(incoming) ? incoming : randomUUID();
    res.setHeader("X-Request-Id", requestId);
    res.setHeader("Cache-Control", "no-store");

    RequestContextStore.run(
      {
        requestId,
        ipAddress: req.ip ?? null,
        userAgent:
          typeof req.headers["user-agent"] === "string" ? req.headers["user-agent"].slice(0, 512) : null,
        audit: { flags: new Set(), metadata: {} },
      },
      () => {
        const phiKeys = Object.keys(req.query ?? {}).filter(isPhiKey);
        if (phiKeys.length > 0) {
          next(
            new BadRequestException({
              code: "PHI_IN_URL",
              message: "Identifying data must be sent in the request body, not the URL",
            }),
          );
          return;
        }
        next();
      },
    );
  }
}
