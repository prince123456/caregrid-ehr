import { Controller, Get, Param, ParseUUIDPipe, Query } from "@nestjs/common";
import { z } from "zod";
import { Permission } from "@caregrid/shared";
import { Audited, RequirePermissions, TenantScoped } from "../common/decorators.js";
import { RequestContextStore } from "../common/request-context.js";
import { ZodPipe } from "../common/zod-pipe.js";
import { AuditService } from "./audit.service.js";

const SearchQuery = z.object({
  patientId: z.uuid().optional(),
  userId: z.uuid().optional(),
  action: z
    .string()
    .regex(/^[A-Z_]+$/)
    .optional(),
  flagged: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  beforeSeq: z.coerce.bigint().optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

const serialise = <T extends { seq: bigint }>(rows: T[]) =>
  rows.map((r) => ({ ...r, seq: r.seq.toString() }));

/** Compliance officer's audit viewer (spec §6). Reading the audit log is itself audited. */
@Controller("audit")
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  @Get("events")
  @TenantScoped("platform-or-organization")
  @RequirePermissions(Permission.AUDIT_READ)
  @Audited({ action: "SEARCH", resourceType: "AuditEvent" })
  async search(@Query(new ZodPipe(SearchQuery)) q: z.infer<typeof SearchQuery>) {
    RequestContextStore.require().audit.metadata.filters = Object.keys(q);
    return serialise(await this.audit.search({ ...q, action: q.action as never }));
  }

  /** "Who viewed this record" report. */
  @Get("patients/:patientId/access-report")
  @RequirePermissions(Permission.AUDIT_READ)
  @Audited({ action: "READ", resourceType: "AccessReport" })
  accessReport(@Param("patientId", new ParseUUIDPipe()) patientId: string) {
    return this.audit.accessReport(patientId);
  }

  @Get("verify")
  @TenantScoped("platform-or-organization")
  @RequirePermissions(Permission.AUDIT_VERIFY)
  @Audited({ action: "READ", resourceType: "AuditChain" })
  verify() {
    return this.audit.verifyChain();
  }
}
