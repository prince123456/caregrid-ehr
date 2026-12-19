import { createHash, randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { jwtVerify, SignJWT } from "jose";
import { APP_CONFIG, type AppConfig } from "../config/config.js";
import { AuthRequiredError } from "../common/errors.js";
import type { Principal } from "../common/request-context.js";
import { PrismaService, type Tx } from "../database/prisma.service.js";
import type { AuthMethod, UserKind } from "../generated/prisma/enums.js";

const ISSUER = "caregrid-api";
const AUDIENCE = "caregrid";

export interface IssuedSession {
  accessToken: string;
  sessionId: string;
  expiresAt: Date;
  idleTimeoutSeconds: number;
}

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/**
 * Server-side sessions with a signed bearer token that only carries the session id. Every request
 * re-checks the session row, so revocation, idle timeout (15 minutes for staff by default) and
 * account disablement take effect immediately.
 */
@Injectable()
export class SessionService {
  private readonly key: Uint8Array;

  constructor(
    private readonly db: PrismaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {
    this.key = new TextEncoder().encode(config.SESSION_SIGNING_KEY);
  }

  idleTimeoutFor(kind: UserKind): number {
    return (
      (kind === "STAFF" ? this.config.STAFF_IDLE_TIMEOUT_MINUTES : this.config.PATIENT_IDLE_TIMEOUT_MINUTES) *
      60
    );
  }

  async issue(
    tx: Tx,
    params: {
      userId: string;
      kind: UserKind;
      authMethod: AuthMethod;
      mfaVerified: boolean;
      ipAddress: string | null;
      userAgent: string | null;
    },
  ): Promise<IssuedSession> {
    const now = new Date();
    const expiresAt = new Date(now.getTime() + this.config.SESSION_ABSOLUTE_HOURS * 3600_000);
    const idleTimeoutSeconds = this.idleTimeoutFor(params.kind);
    const session = await tx.session.create({
      data: {
        id: randomUUID(),
        userId: params.userId,
        authMethod: params.authMethod,
        mfaVerifiedAt: params.mfaVerified ? now : null,
        ipAddress: params.ipAddress,
        userAgent: params.userAgent?.slice(0, 512) ?? null,
        idleTimeoutSeconds,
        expiresAt,
        lastSeenAt: now,
      },
    });
    await tx.user.update({
      where: { id: params.userId },
      data: { lastLoginAt: now, failedLoginCount: 0, lockedUntil: null },
    });
    const accessToken = await new SignJWT({ sid: session.id })
      .setProtectedHeader({ alg: "HS256", typ: "JWT" })
      .setSubject(params.userId)
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setIssuedAt()
      .setJti(randomUUID())
      .setExpirationTime(expiresAt)
      .sign(this.key);
    return { accessToken, sessionId: session.id, expiresAt, idleTimeoutSeconds };
  }

  /** Validates a bearer token and slides the idle window. Throws AuthRequiredError on any failure. */
  async authenticate(token: string, now = new Date()): Promise<Principal> {
    let sid: string;
    let sub: string;
    try {
      const { payload } = await jwtVerify(token, this.key, {
        issuer: ISSUER,
        audience: AUDIENCE,
        algorithms: ["HS256"],
      });
      if (typeof payload.sid !== "string" || typeof payload.sub !== "string") throw new Error("claims");
      sid = payload.sid;
      sub = payload.sub;
    } catch {
      throw new AuthRequiredError("INVALID_TOKEN");
    }

    return this.db.authn(async (tx) => {
      const session = await tx.session.findUnique({ where: { id: sid }, include: { user: true } });
      if (!session || session.userId !== sub) throw new AuthRequiredError("INVALID_SESSION");
      if (session.revokedAt) throw new AuthRequiredError("SESSION_REVOKED");
      if (session.expiresAt <= now) throw new AuthRequiredError("SESSION_EXPIRED");
      if (session.user.status !== "ACTIVE") {
        await tx.session.update({
          where: { id: sid },
          data: { revokedAt: now, revokedReason: "USER_DISABLED" },
        });
        throw new AuthRequiredError("SESSION_REVOKED");
      }
      const idleSeconds = Math.max(0, Math.floor((now.getTime() - session.lastSeenAt.getTime()) / 1000));
      if (idleSeconds > session.idleTimeoutSeconds) {
        await tx.session.update({
          where: { id: sid },
          data: { revokedAt: now, revokedReason: "IDLE_TIMEOUT" },
        });
        throw new AuthRequiredError("SESSION_IDLE_TIMEOUT", "Session timed out due to inactivity");
      }
      await tx.session.update({ where: { id: sid }, data: { lastSeenAt: now } });
      return {
        userId: session.userId,
        sessionId: session.id,
        kind: session.user.kind,
        isPlatformAdmin: session.user.isPlatformAdmin,
        mfaVerified: session.mfaVerifiedAt !== null,
        idleSeconds,
      };
    });
  }

  revoke(tx: Tx, sessionId: string, reason: string) {
    return tx.session.updateMany({
      where: { id: sessionId, revokedAt: null },
      data: { revokedAt: new Date(), revokedReason: reason },
    });
  }

  listActive(tx: Tx, userId: string) {
    return tx.session.findMany({
      where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
      select: {
        id: true,
        authMethod: true,
        ipAddress: true,
        userAgent: true,
        createdAt: true,
        lastSeenAt: true,
        expiresAt: true,
      },
      orderBy: { lastSeenAt: "desc" },
    });
  }
}
