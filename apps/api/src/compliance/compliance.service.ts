import { Injectable } from "@nestjs/common";
import { createLogger, redact } from "@caregrid/shared";
import { RequestContextStore } from "../common/request-context.js";
import { PrismaService, type Tx } from "../database/prisma.service.js";
import type { AlertSeverity, ComplianceAlertKind } from "../generated/prisma/enums.js";

const log = createLogger({ name: "compliance" });

export interface RaiseAlert {
  kind: ComplianceAlertKind;
  severity: AlertSeverity;
  organizationId: string | null;
  userId?: string | null;
  patientId?: string | null;
  breakGlassId?: string | null;
  details?: Record<string, unknown>;
}

/**
 * Compliance alerting. Alerts are stored for the compliance officer's queue immediately; real-time
 * push (WebSocket / email / pager) is attached by the notifications module in Phase 6.
 */
@Injectable()
export class ComplianceService {
  constructor(private readonly db: PrismaService) {}

  async raise(alert: RaiseAlert): Promise<string> {
    const ctx = RequestContextStore.get();
    const row = await this.db.withContext(
      {
        userId: ctx?.principal?.userId ?? null,
        organizationId: alert.organizationId,
        platform: alert.organizationId === null,
      },
      (tx: Tx) =>
        tx.complianceAlert.create({
          data: {
            kind: alert.kind,
            severity: alert.severity,
            organizationId: alert.organizationId,
            userId: alert.userId ?? null,
            patientId: alert.patientId ?? null,
            breakGlassId: alert.breakGlassId ?? null,
            details: redact(alert.details ?? {}) as object,
          },
          select: { id: true },
        }),
    );
    log.warn(
      { alertId: row.id, kind: alert.kind, severity: alert.severity, organizationId: alert.organizationId },
      "compliance alert raised",
    );
    return row.id;
  }

  list(params: { unacknowledgedOnly: boolean; limit: number }) {
    return this.db.tenant((tx: Tx) =>
      tx.complianceAlert.findMany({
        where: params.unacknowledgedOnly ? { acknowledgedAt: null } : {},
        orderBy: { createdAt: "desc" },
        take: params.limit,
      }),
    );
  }

  acknowledge(alertId: string, userId: string) {
    return this.db.tenant((tx: Tx) =>
      tx.complianceAlert.update({
        where: { id: alertId },
        data: { acknowledgedAt: new Date(), acknowledgedById: userId },
      }),
    );
  }
}
