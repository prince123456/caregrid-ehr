import {
  Body,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import { z } from "zod";
import { Audited, Public, TenantScoped } from "../common/decorators.js";
import { RequestContextStore } from "../common/request-context.js";
import { ZodPipe } from "../common/zod-pipe.js";
import { PrismaService, type Tx } from "../database/prisma.service.js";
import { AuditService } from "../audit/audit.service.js";
import { LocalAuthService, type ClientMeta } from "./local-auth.service.js";
import { OidcService } from "./oidc.service.js";
import { SessionService } from "./session.service.js";

const LoginBody = z.object({ email: z.email().max(254), password: z.string().min(1).max(256) });
const MfaBody = z
  .object({
    challengeToken: z.string().min(20).max(200),
    code: z
      .string()
      .regex(/^\d{6}$/)
      .optional(),
    recoveryCode: z.string().min(16).max(32).optional(),
  })
  .refine((b) => Boolean(b.code) !== Boolean(b.recoveryCode), {
    message: "Provide exactly one of code or recoveryCode",
  });
const EnrollStartBody = z.object({
  challengeToken: z.string().min(20).max(200),
  label: z.string().max(64).optional(),
});
const EnrollConfirmBody = z.object({
  challengeToken: z.string().min(20).max(200),
  code: z.string().regex(/^\d{6}$/),
});
const OidcBody = z.object({ idToken: z.string().min(20).max(8192) });

function meta(): ClientMeta {
  const ctx = RequestContextStore.require();
  return { ipAddress: ctx.ipAddress, userAgent: ctx.userAgent };
}

const sessionView = (s: { accessToken: string; expiresAt: Date; idleTimeoutSeconds: number }) => ({
  accessToken: s.accessToken,
  tokenType: "Bearer",
  expiresAt: s.expiresAt,
  idleTimeoutSeconds: s.idleTimeoutSeconds,
});

@Controller("auth")
export class AuthController {
  constructor(
    private readonly local: LocalAuthService,
    private readonly oidc: OidcService,
    private readonly sessions: SessionService,
    private readonly db: PrismaService,
    private readonly audit: AuditService,
  ) {}

  @Public()
  @Post("login")
  @HttpCode(200)
  async login(@Body(new ZodPipe(LoginBody)) body: z.infer<typeof LoginBody>) {
    const r = await this.local.login(body.email, body.password, meta());
    return r.status === "AUTHENTICATED" ? { status: r.status, ...sessionView(r) } : r;
  }

  @Public()
  @Post("mfa/verify")
  @HttpCode(200)
  async verify(@Body(new ZodPipe(MfaBody)) body: z.infer<typeof MfaBody>) {
    return {
      status: "AUTHENTICATED",
      ...sessionView(await this.local.verifyMfa(body.challengeToken, body, meta())),
    };
  }

  @Public()
  @Post("mfa/enroll/start")
  @HttpCode(200)
  enrollStart(@Body(new ZodPipe(EnrollStartBody)) body: z.infer<typeof EnrollStartBody>) {
    return this.local.startEnrollment(body.challengeToken, body.label);
  }

  @Public()
  @Post("mfa/enroll/confirm")
  @HttpCode(200)
  async enrollConfirm(@Body(new ZodPipe(EnrollConfirmBody)) body: z.infer<typeof EnrollConfirmBody>) {
    const r = await this.local.confirmEnrollment(body.challengeToken, body.code, meta());
    return { status: "AUTHENTICATED", ...sessionView(r), recoveryCodes: r.recoveryCodes };
  }

  @Public()
  @Post("oidc/session")
  @HttpCode(200)
  async oidcSession(@Body(new ZodPipe(OidcBody)) body: z.infer<typeof OidcBody>) {
    if (!this.oidc.enabled) throw new NotFoundException();
    return { status: "AUTHENTICATED", ...sessionView(await this.oidc.exchange(body.idToken, meta())) };
  }

  @Post("logout")
  @HttpCode(200)
  @TenantScoped("none")
  @Audited({ action: "LOGOUT", resourceType: "Session" })
  async logout() {
    const ctx = RequestContextStore.require();
    ctx.audit.resourceId = ctx.principal!.sessionId;
    await this.db.self((tx: Tx) => this.sessions.revoke(tx, ctx.principal!.sessionId, "LOGOUT"));
    return { status: "LOGGED_OUT" };
  }

  /** Device / session management (spec §6). */
  @Get("sessions")
  @TenantScoped("none")
  @Audited({ action: "READ", resourceType: "Session" })
  listSessions(@Req() _req: Request) {
    const principal = RequestContextStore.require().principal!;
    return this.db.self(async (tx: Tx) =>
      (await this.sessions.listActive(tx, principal.userId)).map((s) => ({
        ...s,
        current: s.id === principal.sessionId,
      })),
    );
  }

  @Post("sessions/:id/revoke")
  @HttpCode(200)
  @TenantScoped("none")
  @Audited({ action: "SESSION_REVOKE", resourceType: "Session" })
  async revokeSession(@Param("id", new ParseUUIDPipe()) id: string) {
    const ctx = RequestContextStore.require();
    // RLS limits this to the caller's own sessions; someone else's id simply matches nothing.
    const res = await this.db.self((tx: Tx) => this.sessions.revoke(tx, id, "USER_REVOKED"));
    if (res.count === 0)
      throw new NotFoundException({ code: "SESSION_NOT_FOUND", message: "Session not found" });
    ctx.audit.resourceId = id;
    return { status: "REVOKED" };
  }

  /** Current user and the organizations/facilities they can switch between (facility switcher). */
  @Get("me")
  @TenantScoped("none")
  @Audited({ action: "READ", resourceType: "User" })
  async me() {
    const principal = RequestContextStore.require().principal!;
    return this.db.self(async (tx: Tx) => {
      const user = await tx.user.findUniqueOrThrow({
        where: { id: principal.userId },
        select: { id: true, email: true, displayName: true, kind: true, isPlatformAdmin: true },
      });
      const assignments = await tx.roleAssignment.findMany({
        where: { userId: principal.userId, revokedAt: null },
        select: {
          role: true,
          facilityId: true,
          facility: { select: { name: true } },
          organization: { select: { id: true, name: true } },
        },
      });
      const facilityIds = [
        ...new Set(assignments.map((a) => a.facilityId).filter((f): f is string => f !== null)),
      ];
      const contexts = new Map<
        string,
        {
          organizationId: string;
          organizationName: string;
          roles: Array<{ role: string; facilityId: string | null; facilityName: string | null }>;
        }
      >();
      for (const a of assignments) {
        const entry = contexts.get(a.organization.id) ?? {
          organizationId: a.organization.id,
          organizationName: a.organization.name,
          roles: [],
        };
        entry.roles.push({ role: a.role, facilityId: a.facilityId, facilityName: a.facility?.name ?? null });
        contexts.set(a.organization.id, entry);
      }
      return { user, mfaVerified: principal.mfaVerified, contexts: [...contexts.values()], facilityIds };
    });
  }
}
