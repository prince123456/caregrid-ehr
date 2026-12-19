/**
 * OIDC adapter against a real (local) issuer: discovery document + JWKS served over HTTP, ID tokens
 * signed with RS256 exactly as Keycloak / Okta / Entra ID would.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { INestApplication } from "@nestjs/common";
import { exportJWK, generateKeyPair, SignJWT, type JWK } from "jose";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { USERS } from "../../prisma/foundation-seed.js";
import { seed, startApp } from "../support/harness.js";

let issuerServer: Server;
let issuer: string;
let app: INestApplication;
type CryptoKey = Awaited<ReturnType<typeof generateKeyPair>>["privateKey"];
let privateKey: CryptoKey;
let rogueKey: CryptoKey;
const AUD = "caregrid-staff";

async function idToken(
  claims: Record<string, unknown>,
  opts: { key?: CryptoKey; aud?: string; iss?: string } = {},
) {
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "RS256", kid: "test-key" })
    .setIssuer(opts.iss ?? issuer)
    .setAudience(opts.aud ?? AUD)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(opts.key ?? privateKey);
}

beforeAll(async () => {
  await seed();
  const kp = await generateKeyPair("RS256", { extractable: true });
  privateKey = kp.privateKey;
  rogueKey = (await generateKeyPair("RS256")).privateKey;
  const jwk: JWK = { ...(await exportJWK(kp.publicKey)), kid: "test-key", alg: "RS256", use: "sig" };
  issuerServer = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/realms/caregrid/.well-known/openid-configuration") {
      res.end(JSON.stringify({ issuer, jwks_uri: `${issuer}/protocol/openid-connect/certs` }));
    } else if (req.url === "/realms/caregrid/protocol/openid-connect/certs") {
      res.end(JSON.stringify({ keys: [jwk] }));
    } else {
      res.statusCode = 404;
      res.end("{}");
    }
  });
  await new Promise<void>((r) => issuerServer.listen(0, "127.0.0.1", r));
  issuer = `http://127.0.0.1:${(issuerServer.address() as AddressInfo).port}/realms/caregrid`;
  app = await startApp({ AUTH_MODE: "both", OIDC_ISSUER: issuer, OIDC_AUDIENCE: AUD });
});

afterAll(async () => {
  await app?.close();
  await new Promise((r) => issuerServer?.close(r));
});

const exchange = (token: string) =>
  request(app.getHttpServer()).post("/api/v1/auth/oidc/session").send({ idToken: token });

describe("OIDC sign-in", () => {
  it("links a provisioned user by verified email on first login and issues an MFA-verified session", async () => {
    const r = await exchange(
      await idToken({ sub: "kc-patel", email: USERS.patel.email, email_verified: true, amr: ["pwd", "otp"] }),
    ).expect(200);
    const me = await request(app.getHttpServer())
      .get("/api/v1/auth/me")
      .set("authorization", `Bearer ${r.body.accessToken}`)
      .expect(200);
    expect(me.body).toMatchObject({ user: { id: USERS.patel.id }, mfaVerified: true });
    // Subsequent logins match on (issuer, subject) even without email.
    await exchange(await idToken({ sub: "kc-patel", acr: "mfa" })).expect(200);
  });

  it("requires MFA evidence for staff", async () => {
    const r = await exchange(
      await idToken({ sub: "kc-kim", email: USERS.kim.email, email_verified: true, amr: ["pwd"] }),
    ).expect(401);
    expect(r.body.code).toBe("MFA_REQUIRED");
  });

  it("does not link unverified emails or create users just in time", async () => {
    expect(
      (
        await exchange(
          await idToken({ sub: "kc-x", email: USERS.biller.email, email_verified: false, amr: ["otp"] }),
        ).expect(401)
      ).body.code,
    ).toBe("OIDC_LOGIN_REJECTED");
    expect(
      (
        await exchange(
          await idToken({ sub: "kc-y", email: "stranger@example.org", email_verified: true, amr: ["otp"] }),
        ).expect(401)
      ).body.code,
    ).toBe("OIDC_LOGIN_REJECTED");
  });

  it("rejects tokens with the wrong audience, issuer or signature", async () => {
    for (const token of [
      await idToken({ sub: "kc-patel", amr: ["otp"] }, { aud: "another-app" }),
      await idToken({ sub: "kc-patel", amr: ["otp"] }, { iss: "https://evil.example/realms/caregrid" }),
      await idToken({ sub: "kc-patel", amr: ["otp"] }, { key: rogueKey }),
    ]) {
      expect((await exchange(token).expect(401)).body.code).toBe("OIDC_TOKEN_INVALID");
    }
  });

  it("is disabled in local-only mode", async () => {
    const localOnly = await startApp({ AUTH_MODE: "local" });
    try {
      await request(localOnly.getHttpServer())
        .post("/api/v1/auth/oidc/session")
        .send({ idToken: "x".repeat(40) })
        .expect(404);
    } finally {
      await localOnly.close();
    }
  });
});
