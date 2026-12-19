import { Controller, Get, ServiceUnavailableException } from "@nestjs/common";
import { Public } from "../common/decorators.js";
import { PrismaService } from "../database/prisma.service.js";

@Controller("health")
export class HealthController {
  constructor(private readonly db: PrismaService) {}

  @Public()
  @Get("live")
  live() {
    return { status: "ok" };
  }

  @Public()
  @Get("ready")
  async ready() {
    try {
      await this.db.ping();
      return { status: "ok", checks: { database: "ok" } };
    } catch {
      throw new ServiceUnavailableException({ code: "NOT_READY", checks: { database: "down" } });
    }
  }
}
