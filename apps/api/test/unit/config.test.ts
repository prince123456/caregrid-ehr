import { describe, expect, it } from "vitest";
import { loadConfig } from "../../src/config/config.js";

const base = {
  DATABASE_URL: "postgresql://u:p@localhost:5432/db",
  SESSION_SIGNING_KEY: "x".repeat(40),
  LOCAL_KMS_MASTER_KEYS: "k:abc",
  BLIND_INDEX_KEY: "y".repeat(44),
};

describe("loadConfig", () => {
  it("applies secure defaults", () => {
    const c = loadConfig(base);
    expect(c.STAFF_IDLE_TIMEOUT_MINUTES).toBe(15);
    expect(c.LOCKOUT_THRESHOLD).toBe(5);
    expect(c.BREAK_GLASS_MINUTES).toBe(60);
    expect(c.oidcMfaAmrValues).toEqual(["otp", "mfa", "hwk", "swk"]);
  });

  it("names invalid fields without echoing secret values", () => {
    expect(() => loadConfig({ ...base, SESSION_SIGNING_KEY: "short-secret" })).toThrow(/SESSION_SIGNING_KEY/);
    try {
      loadConfig({ ...base, SESSION_SIGNING_KEY: "short-secret" });
    } catch (e) {
      expect(String(e)).not.toContain("short-secret");
    }
  });

  it("requires issuer and audience when OIDC is on, and strong hashing in production", () => {
    expect(() => loadConfig({ ...base, AUTH_MODE: "oidc" })).toThrow(/OIDC_ISSUER/);
    expect(() => loadConfig({ ...base, NODE_ENV: "production", PASSWORD_SCRYPT_N: "1024" })).toThrow(
      /PASSWORD_SCRYPT_N/,
    );
  });
});
