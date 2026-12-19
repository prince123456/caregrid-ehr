import { Controller, Get, Param, ParseUUIDPipe, Post, Query } from "@nestjs/common";
import { z } from "zod";
import { Permission } from "@caregrid/shared";
import { Audited, RequirePermissions } from "../common/decorators.js";
import { RequestContextStore } from "../common/request-context.js";
import { ZodPipe } from "../common/zod-pipe.js";
import { ComplianceService } from "./compliance.service.js";

const ListQuery = z.object({
  open: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

@Controller("compliance/alerts")
export class ComplianceController {
  constructor(private readonly compliance: ComplianceService) {}

  @Get()
  @RequirePermissions(Permission.COMPLIANCE_ALERT_READ)
  @Audited({ action: "READ", resourceType: "ComplianceAlert" })
  list(@Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>) {
    return this.compliance.list({ unacknowledgedOnly: q.open, limit: q.limit });
  }

  @Post(":id/acknowledge")
  @RequirePermissions(Permission.COMPLIANCE_ALERT_READ)
  @Audited({ action: "UPDATE", resourceType: "ComplianceAlert" })
  acknowledge(@Param("id", new ParseUUIDPipe()) id: string) {
    return this.compliance.acknowledge(id, RequestContextStore.require().principal!.userId);
  }
}
