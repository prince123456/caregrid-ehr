import { Body, Controller, Get, HttpCode, Inject, NotFoundException, Post } from "@nestjs/common";
import { z } from "zod";
import { generateTotp } from "@caregrid/shared";
import { APP_CONFIG, type AppConfig } from "../config/config.js";
import { Public } from "../common/decorators.js";
import { ZodPipe } from "../common/zod-pipe.js";

/** Same synthetic secret as prisma/foundation-seed.ts. Only the seeded demo accounts use it. */
const DEMO_TOTP_SECRET = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";

export const DEMO_ACCOUNTS = [
  {
    email: "superadmin@caregrid.test",
    label: "Super Admin",
    description: "Platform console: organizations, feature flags, audit. No PHI without break-the-glass.",
  },
  {
    email: "admin@summit.test",
    label: "Admin (organization)",
    description: "Summit Health admin: staff, roles, facility flags.",
  },
  {
    email: "maya.patel@summit.test",
    label: "User: physician",
    description: "Dr. Maya Patel: schedule, video visits, notes, AI draft, eCR.",
  },
  {
    email: "james.okafor@summit.test",
    label: "User: physician (two organizations)",
    description:
      "Dr. James Okafor works at Summit (Boulder) and Lakeside (Chicago): use the organization switcher.",
  },
  {
    email: "frontdesk@summit.test",
    label: "User: front desk",
    description: "Registration and scheduling. Cannot read clinical notes.",
  },
  {
    email: "compliance@summit.test",
    label: "Compliance officer",
    description: "Audit trail, break-the-glass review, eCR reports.",
  },
] as const;

const TotpBody = z.object({ email: z.email() });

/**
 * Public demo helpers, enabled only with DEMO_MODE=true (synthetic data only). Lists the demo
 * accounts and returns the current authenticator code for those seeded accounts, so reviewers can
 * sign in without installing an authenticator app. Never enable this with real patients.
 */
@Controller("demo")
@Public()
export class DemoController {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  @Get()
  info() {
    if (!this.config.DEMO_MODE) return { enabled: false };
    return {
      enabled: true,
      password: "Summit-Demo-Pass-2026",
      totpSecret: DEMO_TOTP_SECRET,
      accounts: DEMO_ACCOUNTS,
    };
  }

  @Post("totp")
  @HttpCode(200)
  totp(@Body(new ZodPipe(TotpBody)) body: z.infer<typeof TotpBody>) {
    if (!this.config.DEMO_MODE || !DEMO_ACCOUNTS.some((a) => a.email === body.email.toLowerCase()))
      throw new NotFoundException({ code: "NOT_FOUND", message: "Not available" });
    const now = Date.now();
    return { code: generateTotp(DEMO_TOTP_SECRET, now), validForSeconds: 30 - (Math.floor(now / 1000) % 30) };
  }
}
