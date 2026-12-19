import { Injectable } from "@nestjs/common";
import { redact } from "@caregrid/shared";
import { RequestContextStore } from "../common/request-context.js";
import { PrismaService, type Tx } from "../database/prisma.service.js";
import type { AuditAction, AuditOutcome } from "../generated/prisma/enums.js";

export interface AuditRecord {
  action: AuditAction;
  outcome: AuditOutcome;
  organizationId?: string | null;
  facilityId?: string | null;
  userId?: string | null;
  actorRoles?: string[];
  patientId?: string | null;
  resourceType?: string | null;
  resourceId?: string | null;
  /** A reason code (e.g. NO_CARE_RELATIONSHIP) or, for break-the-glass, the user's justification. */
  reason?: string | null;
  flags?: string[];
  /** PHI-free context: ids, codes, counts. Redacted again defensively. */
  metadata?: Record<string, unknown>;
}

export interface AuditQuery {
  patientId?: string;
  userId?: string;
  action?: AuditAction;
  flagged?: boolean;
  from?: Date;
  to?: Date;
  limit: number;
  beforeSeq?: bigint;
}

/**
 * Writes the append-only audit trail. Hashing and sequencing happen in the database trigger;
 * this service only supplies the facts. Each event is written in its own short transaction so
 * that the chain lock is held as briefly as possible and the event survives a business rollback.
 */
@Injectable()
export class AuditService {
  constructor(private readonly db: PrismaService) {}

  /** Fills request-derived fields (user, tenant, IP, user agent, request id) from the context. */
  async record(event: AuditRecord): Promise<void> {
    const ctx = RequestContextStore.get();
    const orgId =
      event.organizationId !== undefined ? event.organizationId : (ctx?.tenant?.organizationId ?? null);
    const userId = event.userId !== undefined ? event.userId : (ctx?.principal?.userId ?? null);
    const facilityId = event.facilityId !== undefined ? event.facilityId : (ctx?.tenant?.facilityId ?? null);
    const roles = event.actorRoles ?? ctx?.tenant?.roles ?? [];
    const metadata = JSON.stringify(redact(event.metadata ?? {}));
    await this.db.withContext(
      { userId, organizationId: orgId },
      (tx) =>
        tx.$executeRaw`
        INSERT INTO audit_events (id, organization_id, facility_id, user_id, actor_roles, patient_id,
          resource_type, resource_id, action, outcome, reason, ip_address, user_agent, request_id, flags, metadata)
        VALUES (gen_random_uuid(), ${orgId}::uuid, ${facilityId}::uuid, ${userId}::uuid, ${roles}::text[],
          ${event.patientId ?? null}::uuid, ${event.resourceType ?? null}, ${event.resourceId ?? null},
          ${event.action}::"AuditAction", ${event.outcome}::"AuditOutcome", ${event.reason ?? null},
          ${ctx?.ipAddress ?? null}, ${ctx?.userAgent ?? null}, ${ctx?.requestId ?? null},
          ${event.flags ?? []}::text[], ${metadata}::jsonb)`,
    );
  }

  /** Compliance search within the active organization (RLS-scoped). */
  search(q: AuditQuery) {
    return this.db.tenant((tx: Tx) =>
      tx.auditEvent.findMany({
        where: {
          patientId: q.patientId,
          userId: q.userId,
          action: q.action,
          occurredAt: { gte: q.from, lte: q.to },
          seq: q.beforeSeq ? { lt: q.beforeSeq } : undefined,
          ...(q.flagged ? { NOT: { flags: { isEmpty: true } } } : {}),
        },
        orderBy: { seq: "desc" },
        take: q.limit,
      }),
    );
  }

  /** "Who viewed this record": every user who touched the patient's data, with counts. */
  accessReport(patientId: string) {
    return this.db.tenant((tx: Tx) =>
      tx.auditEvent.groupBy({
        by: ["userId", "action", "outcome"],
        where: { patientId, userId: { not: null } },
        _count: { _all: true },
        _min: { occurredAt: true },
        _max: { occurredAt: true },
      }),
    );
  }

  async verifyChain(): Promise<{
    intact: boolean;
    firstBrokenSeq: string | null;
    rowsChecked: string;
    headSeq: string;
  }> {
    const rows = await this.db.tenant(
      (tx: Tx) =>
        tx.$queryRaw<Array<{ first_broken_seq: bigint | null; rows_checked: bigint; head_seq: bigint }>>`
        SELECT * FROM audit_verify_chain()`,
    );
    const r = rows[0]!;
    return {
      intact: r.first_broken_seq === null,
      firstBrokenSeq: r.first_broken_seq?.toString() ?? null,
      rowsChecked: r.rows_checked.toString(),
      headSeq: r.head_seq.toString(),
    };
  }
}
