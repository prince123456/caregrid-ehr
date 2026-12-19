import { randomBytes } from "node:crypto";
import { HttpException, HttpStatus, Inject, Injectable } from "@nestjs/common";
import {
  base32Encode,
  FieldCipher,
  generateTotpSecret,
  hashPassword,
  otpauthUri,
  verifyPassword,
  verifyTotp,
} from "@caregrid/shared";
import { APP_CONFIG, type AppConfig } from "../config/config.js";
import { AuthRequiredError } from "../common/errors.js";
import { AuditService } from "../audit/audit.service.js";
import { PrismaService, type Tx } from "../database/prisma.service.js";
import type { ChallengePurpose } from "../generated/prisma/enums.js";
import { SessionService, sha256, type IssuedSession } from "./session.service.js";

const CHALLENGE_TTL_MS = 5 * 60_000;
const MAX_CHALLENGE_ATTEMPTS = 5;
const RECOVERY_CODE_COUNT = 10;

export type LoginResult =
  | { status: "MFA_REQUIRED"; challengeToken: string; methods: Array<"totp" | "recovery_code"> }
  | { status: "MFA_ENROLLMENT_REQUIRED"; challengeToken: string }
  | ({ status: "AUTHENTICATED" } & IssuedSession);

export interface ClientMeta {
  ipAddress: string | null;
  userAgent: string | null;
}

class InvalidCredentials extends HttpException {
  constructor(code = "INVALID_CREDENTIALS") {
    // One message for unknown user, wrong password and locked account: no account enumeration.
    super({ code, message: "Invalid credentials or account locked" }, HttpStatus.UNAUTHORIZED);
  }
}

const totpContext = (userId: string) => `user:${userId}:totp`;

/**
 * Local identity provider: password + TOTP. Used for development, tests and organizations without
 * an enterprise IdP. Staff accounts cannot obtain a session without completing MFA.
 */
@Injectable()
export class LocalAuthService {
  private dummyHash: Promise<string>;

  constructor(
    private readonly db: PrismaService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
    private readonly cipher: FieldCipher,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {
    // Verified against for unknown users so response timing does not reveal whether an account exists.
    this.dummyHash = hashPassword(randomBytes(16).toString("hex"), this.scryptParams());
  }

  scryptParams() {
    return { N: this.config.PASSWORD_SCRYPT_N, r: 8, p: 1 };
  }

  async login(emailInput: string, password: string, meta: ClientMeta): Promise<LoginResult> {
    const email = emailInput.trim().toLowerCase();
    const now = new Date();
    const outcome = await this.db.authn(async (tx) => {
      const user = await tx.user.findUnique({
        where: { email },
        include: { mfaFactors: { where: { confirmedAt: { not: null }, disabledAt: null } } },
      });
      if (!user || !user.passwordHash) {
        await verifyPassword(password, await this.dummyHash);
        return { kind: "fail" as const, userId: null, reason: "UNKNOWN_USER_OR_NO_PASSWORD" };
      }
      if (user.lockedUntil && user.lockedUntil > now) {
        return { kind: "fail" as const, userId: user.id, reason: "ACCOUNT_LOCKED" };
      }
      if (user.status !== "ACTIVE")
        return { kind: "fail" as const, userId: user.id, reason: "ACCOUNT_DISABLED" };

      if (!(await verifyPassword(password, user.passwordHash))) {
        const locked = await this.registerFailure(tx, user.id, user.failedLoginCount, now);
        return { kind: "fail" as const, userId: user.id, reason: "BAD_PASSWORD", locked };
      }

      const hasTotp = user.mfaFactors.some((f) => f.type === "TOTP");
      if (hasTotp) {
        return {
          kind: "challenge" as const,
          userId: user.id,
          purpose: "MFA_VERIFY" as const,
          token: await this.createChallenge(tx, user.id, "MFA_VERIFY"),
        };
      }
      if (user.kind === "STAFF") {
        return {
          kind: "challenge" as const,
          userId: user.id,
          purpose: "MFA_ENROLL" as const,
          token: await this.createChallenge(tx, user.id, "MFA_ENROLL"),
        };
      }
      const session = await this.sessions.issue(tx, {
        userId: user.id,
        kind: user.kind,
        authMethod: "LOCAL_PASSWORD_TOTP",
        mfaVerified: false,
        ...meta,
      });
      return { kind: "session" as const, userId: user.id, session };
    });

    if (outcome.kind === "fail") {
      await this.audit.record({
        action: "LOGIN_FAILED",
        outcome: "DENIED",
        userId: outcome.userId,
        organizationId: null,
        reason: outcome.reason,
        resourceType: "Session",
      });
      if ("locked" in outcome && outcome.locked) {
        await this.audit.record({
          action: "ACCOUNT_LOCKED",
          outcome: "SUCCESS",
          userId: outcome.userId,
          organizationId: null,
          resourceType: "User",
          resourceId: outcome.userId,
        });
      }
      throw new InvalidCredentials();
    }
    if (outcome.kind === "challenge") {
      return outcome.purpose === "MFA_VERIFY"
        ? { status: "MFA_REQUIRED", challengeToken: outcome.token, methods: ["totp", "recovery_code"] }
        : { status: "MFA_ENROLLMENT_REQUIRED", challengeToken: outcome.token };
    }
    await this.audit.record({
      action: "LOGIN",
      outcome: "SUCCESS",
      userId: outcome.userId,
      organizationId: null,
      resourceType: "Session",
      resourceId: outcome.session.sessionId,
      metadata: { method: "password" },
    });
    return { status: "AUTHENTICATED", ...outcome.session };
  }

  /** Second factor: a TOTP code or a single-use recovery code. */
  async verifyMfa(
    challengeToken: string,
    factor: { code?: string; recoveryCode?: string },
    meta: ClientMeta,
  ): Promise<IssuedSession> {
    const now = new Date();
    const result = await this.db.authn(async (tx) => {
      const challenge = await this.loadChallenge(tx, challengeToken, "MFA_VERIFY", now);
      const user = await tx.user.findUniqueOrThrow({ where: { id: challenge.userId } });
      if (user.lockedUntil && user.lockedUntil > now)
        return { ok: false as const, userId: user.id, reason: "ACCOUNT_LOCKED" };

      let method: "LOCAL_PASSWORD_TOTP" | "LOCAL_PASSWORD_RECOVERY_CODE" | null = null;
      if (factor.code) {
        const totp = await tx.mfaFactor.findFirst({
          where: { userId: user.id, type: "TOTP", confirmedAt: { not: null }, disabledAt: null },
        });
        if (totp?.secretEnc) {
          const secret = await this.cipher.decrypt(totp.secretEnc, totpContext(user.id));
          const counter = verifyTotp(factor.code, secret, now.getTime(), {
            lastUsedCounter: totp.lastUsedCounter === null ? null : Number(totp.lastUsedCounter),
          });
          if (counter !== null) {
            // Conditional update closes the race where two requests replay the same code concurrently.
            const claimed = await tx.mfaFactor.updateMany({
              where: {
                id: totp.id,
                OR: [{ lastUsedCounter: null }, { lastUsedCounter: { lt: BigInt(counter) } }],
              },
              data: { lastUsedCounter: BigInt(counter) },
            });
            if (claimed.count === 1) method = "LOCAL_PASSWORD_TOTP";
          }
        }
      } else if (factor.recoveryCode) {
        const used = await tx.mfaRecoveryCode.updateMany({
          where: {
            userId: user.id,
            codeHash: sha256(normaliseRecoveryCode(factor.recoveryCode)),
            usedAt: null,
          },
          data: { usedAt: now },
        });
        if (used.count === 1) method = "LOCAL_PASSWORD_RECOVERY_CODE";
      }

      if (!method) {
        await tx.loginChallenge.update({ where: { id: challenge.id }, data: { attempts: { increment: 1 } } });
        const locked = await this.registerFailure(tx, user.id, user.failedLoginCount, now);
        return { ok: false as const, userId: user.id, reason: "BAD_SECOND_FACTOR", locked };
      }
      await tx.loginChallenge.update({ where: { id: challenge.id }, data: { consumedAt: now } });
      const session = await this.sessions.issue(tx, {
        userId: user.id,
        kind: user.kind,
        authMethod: method,
        mfaVerified: true,
        ...meta,
      });
      return { ok: true as const, userId: user.id, session, method };
    });

    if (!result.ok) {
      await this.audit.record({
        action: "MFA_FAILED",
        outcome: "DENIED",
        userId: result.userId,
        organizationId: null,
        reason: result.reason,
        resourceType: "Session",
      });
      if ("locked" in result && result.locked) {
        await this.audit.record({
          action: "ACCOUNT_LOCKED",
          outcome: "SUCCESS",
          userId: result.userId,
          organizationId: null,
          resourceType: "User",
          resourceId: result.userId,
        });
      }
      throw new InvalidCredentials("INVALID_SECOND_FACTOR");
    }
    await this.audit.record({
      action: "LOGIN",
      outcome: "SUCCESS",
      userId: result.userId,
      organizationId: null,
      resourceType: "Session",
      resourceId: result.session.sessionId,
      metadata: { method: result.method },
    });
    return result.session;
  }

  /** First-time TOTP enrolment (staff are forced here on first login). */
  async startEnrollment(challengeToken: string, accountLabel?: string) {
    return this.db.authn(async (tx) => {
      const challenge = await this.loadChallenge(tx, challengeToken, "MFA_ENROLL", new Date());
      const user = await tx.user.findUniqueOrThrow({ where: { id: challenge.userId } });
      const secret = generateTotpSecret();
      await tx.mfaFactor.updateMany({
        where: { userId: user.id, confirmedAt: null, disabledAt: null },
        data: { disabledAt: new Date() },
      });
      await tx.mfaFactor.create({
        data: {
          userId: user.id,
          type: "TOTP",
          label: accountLabel?.slice(0, 64) || "Authenticator app",
          secretEnc: await this.cipher.encrypt(secret, totpContext(user.id)),
        },
      });
      return {
        secret,
        otpauthUri: otpauthUri({ issuer: this.config.MFA_ISSUER_NAME, account: user.email, secret }),
      };
    });
  }

  async confirmEnrollment(
    challengeToken: string,
    code: string,
    meta: ClientMeta,
  ): Promise<IssuedSession & { recoveryCodes: string[] }> {
    const now = new Date();
    const result = await this.db.authn(async (tx) => {
      const challenge = await this.loadChallenge(tx, challengeToken, "MFA_ENROLL", now);
      const user = await tx.user.findUniqueOrThrow({ where: { id: challenge.userId } });
      const pending = await tx.mfaFactor.findFirst({
        where: { userId: user.id, type: "TOTP", confirmedAt: null, disabledAt: null },
        orderBy: { createdAt: "desc" },
      });
      const secret = pending?.secretEnc
        ? await this.cipher.decrypt(pending.secretEnc, totpContext(user.id))
        : null;
      const counter = secret ? verifyTotp(code, secret, now.getTime()) : null;
      if (!pending || counter === null) {
        await tx.loginChallenge.update({ where: { id: challenge.id }, data: { attempts: { increment: 1 } } });
        return { ok: false as const, userId: user.id };
      }
      await tx.mfaFactor.update({
        where: { id: pending.id },
        data: { confirmedAt: now, lastUsedCounter: BigInt(counter) },
      });
      const recoveryCodes = Array.from({ length: RECOVERY_CODE_COUNT }, () =>
        formatRecoveryCode(base32Encode(randomBytes(10))),
      );
      await tx.mfaRecoveryCode.updateMany({
        where: { userId: user.id, usedAt: null },
        data: { usedAt: now },
      });
      await tx.mfaRecoveryCode.createMany({
        data: recoveryCodes.map((c) => ({ userId: user.id, codeHash: sha256(normaliseRecoveryCode(c)) })),
      });
      await tx.loginChallenge.update({ where: { id: challenge.id }, data: { consumedAt: now } });
      const session = await this.sessions.issue(tx, {
        userId: user.id,
        kind: user.kind,
        authMethod: "LOCAL_PASSWORD_TOTP",
        mfaVerified: true,
        ...meta,
      });
      return { ok: true as const, userId: user.id, session, recoveryCodes };
    });
    if (!result.ok) {
      await this.audit.record({
        action: "MFA_FAILED",
        outcome: "DENIED",
        userId: result.userId,
        organizationId: null,
        reason: "ENROLLMENT_CODE_INVALID",
        resourceType: "MfaFactor",
      });
      throw new InvalidCredentials("INVALID_SECOND_FACTOR");
    }
    await this.audit.record({
      action: "MFA_ENROLL",
      outcome: "SUCCESS",
      userId: result.userId,
      organizationId: null,
      resourceType: "MfaFactor",
    });
    await this.audit.record({
      action: "LOGIN",
      outcome: "SUCCESS",
      userId: result.userId,
      organizationId: null,
      resourceType: "Session",
      resourceId: result.session.sessionId,
      metadata: { method: "password+totp-enroll" },
    });
    return { ...result.session, recoveryCodes: result.recoveryCodes };
  }

  private async createChallenge(tx: Tx, userId: string, purpose: ChallengePurpose): Promise<string> {
    const token = randomBytes(32).toString("base64url");
    await tx.loginChallenge.create({
      data: { userId, purpose, tokenHash: sha256(token), expiresAt: new Date(Date.now() + CHALLENGE_TTL_MS) },
    });
    return token;
  }

  private async loadChallenge(tx: Tx, token: string, purpose: ChallengePurpose, now: Date) {
    const challenge = await tx.loginChallenge.findUnique({ where: { tokenHash: sha256(token) } });
    if (
      !challenge ||
      challenge.purpose !== purpose ||
      challenge.consumedAt ||
      challenge.expiresAt <= now ||
      challenge.attempts >= MAX_CHALLENGE_ATTEMPTS
    ) {
      throw new AuthRequiredError(
        "INVALID_CHALLENGE",
        "Login challenge is invalid or expired; sign in again",
      );
    }
    return challenge;
  }

  /** Counts a failure; locks the account for LOCKOUT_MINUTES at the threshold. Returns true if it locked. */
  private async registerFailure(
    tx: Tx,
    userId: string,
    previousFailures: number,
    now: Date,
  ): Promise<boolean> {
    const failures = previousFailures + 1;
    const lock = failures >= this.config.LOCKOUT_THRESHOLD;
    await tx.user.update({
      where: { id: userId },
      data: lock
        ? { failedLoginCount: 0, lockedUntil: new Date(now.getTime() + this.config.LOCKOUT_MINUTES * 60_000) }
        : { failedLoginCount: failures },
    });
    if (lock)
      await tx.session.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: now, revokedReason: "ACCOUNT_LOCKED" },
      });
    return lock;
  }
}

function formatRecoveryCode(raw: string): string {
  return `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}`;
}

function normaliseRecoveryCode(code: string): string {
  return code.toUpperCase().replace(/[^A-Z2-7]/g, "");
}
