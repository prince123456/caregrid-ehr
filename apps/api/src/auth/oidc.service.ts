import { HttpException, HttpStatus, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { createRemoteJWKSet, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from "jose";
import { APP_CONFIG, type AppConfig } from "../config/config.js";
import { AuditService } from "../audit/audit.service.js";
import { PrismaService } from "../database/prisma.service.js";
import type { ClientMeta } from "./local-auth.service.js";
import { SessionService, type IssuedSession } from "./session.service.js";

/** Pluggable key source so tests (and air-gapped deployments) can supply JWKS directly. */
export const OIDC_KEY_RESOLVER = Symbol("OIDC_KEY_RESOLVER");
export type OidcKeyResolver = () => Promise<JWTVerifyGetKey>;

export function discoveryKeyResolver(issuer: string, jwksUri?: string): OidcKeyResolver {
  let cached: JWTVerifyGetKey | undefined = jwksUri
    ? createRemoteJWKSet(new URL(jwksUri), { cooldownDuration: 30_000, cacheMaxAge: 600_000 })
    : undefined;
  return async () => {
    if (cached) return cached;
    const res = await fetch(new URL(`${issuer.replace(/\/$/, "")}/.well-known/openid-configuration`), {
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(`OIDC discovery failed (${res.status})`);
    const doc = (await res.json()) as { issuer?: string; jwks_uri?: string };
    if (doc.issuer !== issuer || !doc.jwks_uri)
      throw new Error("OIDC discovery document does not match issuer");
    cached = createRemoteJWKSet(new URL(doc.jwks_uri), { cooldownDuration: 30_000, cacheMaxAge: 600_000 });
    return cached;
  };
}

class OidcRejected extends HttpException {
  constructor(code: string, message: string) {
    super({ code, message }, HttpStatus.UNAUTHORIZED);
  }
}

/**
 * Enterprise identity provider adapter (Keycloak, Okta, Azure AD / Entra ID). The staff web app runs
 * the authorization-code + PKCE flow against the IdP and posts the resulting ID token here; we
 * verify it, require proof of MFA (acr/amr), map it to a provisioned CareGrid user and issue a
 * CareGrid session. Users are never created just-in-time: workforce accounts are provisioned.
 */
@Injectable()
export class OidcService {
  constructor(
    private readonly db: PrismaService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(OIDC_KEY_RESOLVER) private readonly keys: OidcKeyResolver,
  ) {}

  get enabled() {
    return this.config.AUTH_MODE !== "local";
  }

  hasMfaEvidence(claims: JWTPayload): boolean {
    const acr = typeof claims.acr === "string" ? claims.acr : undefined;
    const amr = Array.isArray(claims.amr)
      ? (claims.amr as unknown[]).filter((x): x is string => typeof x === "string")
      : [];
    return (
      (acr !== undefined && this.config.oidcMfaAcrValues.includes(acr)) ||
      amr.some((m) => this.config.oidcMfaAmrValues.includes(m))
    );
  }

  async exchange(idToken: string, meta: ClientMeta): Promise<IssuedSession> {
    if (!this.enabled) throw new NotFoundException();
    const issuer = this.config.OIDC_ISSUER!;
    let claims: JWTPayload;
    try {
      ({ payload: claims } = await jwtVerify(idToken, await this.keys(), {
        issuer,
        audience: this.config.OIDC_AUDIENCE!,
        algorithms: ["RS256", "PS256", "ES256"],
        clockTolerance: 30,
        maxTokenAge: "10m",
      }));
    } catch {
      await this.audit.record({
        action: "LOGIN_FAILED",
        outcome: "DENIED",
        userId: null,
        organizationId: null,
        reason: "OIDC_TOKEN_INVALID",
        resourceType: "Session",
      });
      throw new OidcRejected("OIDC_TOKEN_INVALID", "Identity token could not be verified");
    }

    const subject = claims.sub!;
    const email = typeof claims.email === "string" ? claims.email.toLowerCase() : null;
    const emailVerified = claims.email_verified === true;
    const mfa = this.hasMfaEvidence(claims);

    const result = await this.db.authn(async (tx) => {
      let user = await tx.user.findUnique({
        where: { oidcIssuer_oidcSubject: { oidcIssuer: issuer, oidcSubject: subject } },
      });
      if (!user && email && emailVerified) {
        // First federated login of a provisioned user: link the IdP subject once.
        const byEmail = await tx.user.findUnique({ where: { email } });
        if (byEmail && !byEmail.oidcSubject) {
          user = await tx.user.update({
            where: { id: byEmail.id },
            data: { oidcIssuer: issuer, oidcSubject: subject },
          });
        }
      }
      if (!user) return { ok: false as const, userId: null, reason: "OIDC_USER_NOT_PROVISIONED" };
      if (user.status !== "ACTIVE")
        return { ok: false as const, userId: user.id, reason: "ACCOUNT_DISABLED" };
      if (user.kind === "STAFF" && !mfa)
        return { ok: false as const, userId: user.id, reason: "MFA_NOT_PERFORMED_AT_IDP" };
      const session = await this.sessions.issue(tx, {
        userId: user.id,
        kind: user.kind,
        authMethod: "OIDC",
        mfaVerified: mfa,
        ...meta,
      });
      return { ok: true as const, userId: user.id, session };
    });

    if (!result.ok) {
      await this.audit.record({
        action: "LOGIN_FAILED",
        outcome: "DENIED",
        userId: result.userId,
        organizationId: null,
        reason: result.reason,
        resourceType: "Session",
      });
      throw result.reason === "MFA_NOT_PERFORMED_AT_IDP"
        ? new OidcRejected("MFA_REQUIRED", "Multi-factor authentication is required for staff")
        : new OidcRejected("OIDC_LOGIN_REJECTED", "Account is not permitted to sign in");
    }
    await this.audit.record({
      action: "LOGIN",
      outcome: "SUCCESS",
      userId: result.userId,
      organizationId: null,
      resourceType: "Session",
      resourceId: result.session.sessionId,
      metadata: { method: "oidc" },
    });
    return result.session;
  }
}
