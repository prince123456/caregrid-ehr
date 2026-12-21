import { Controller, Get, Param, ParseUUIDPipe } from "@nestjs/common";
import { Permission } from "@caregrid/shared";
import { Audited, RequireFeature, RequirePermissions } from "../common/decorators.js";
import { RequestContextStore } from "../common/request-context.js";
import { PrismaService, type Tx } from "../database/prisma.service.js";

/** eCR dashboard: reports sent to public health, their reportability response, and the eICR itself. */
@Controller("ecr")
@RequireFeature("interop.ecr")
export class EcrController {
  constructor(private readonly db: PrismaService) {}

  @Get()
  @RequirePermissions(Permission.ECR_READ)
  @Audited({ action: "READ", resourceType: "EcrReport" })
  list() {
    return this.db.tenant((tx: Tx) =>
      tx.ecrReport.findMany({
        orderBy: { createdAt: "desc" },
        take: 200,
        select: {
          id: true,
          patientId: true,
          encounterId: true,
          triggerCode: true,
          triggerDisplay: true,
          jurisdiction: true,
          status: true,
          reportability: true,
          submittedAt: true,
          createdAt: true,
        },
      }),
    );
  }

  @Get(":id")
  @RequirePermissions(Permission.ECR_READ)
  @Audited({ action: "DISCLOSE", resourceType: "EcrReport" })
  async get(@Param("id", new ParseUUIDPipe()) id: string) {
    const row = await this.db.tenant((tx: Tx) => tx.ecrReport.findFirstOrThrow({ where: { id } }));
    RequestContextStore.require().audit.patientId = row.patientId;
    return row;
  }
}
