import { z } from "zod";

const csv = (s: string) =>
  s
    .split(/[\s,]+/)
    .map((x) => x.trim())
    .filter(Boolean);

const schema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    PORT: z.coerce.number().int().positive().default(3000),
    LOG_LEVEL: z.string().default("info"),
    DATABASE_URL: z.string().url(),
    SESSION_SIGNING_KEY: z.string().min(32),
    LOCAL_KMS_MASTER_KEYS: z.string().min(1),
    BLIND_INDEX_KEY: z.string().min(32),
    AUTH_MODE: z.enum(["local", "oidc", "both"]).default("local"),
    OIDC_ISSUER: z.string().url().optional(),
    OIDC_AUDIENCE: z.string().optional(),
    /** Optional: fetch signing keys from this URL instead of discovery (e.g. an internal network name). */
    OIDC_JWKS_URI: z.string().url().optional(),
    OIDC_MFA_ACR_VALUES: z.string().default("mfa"),
    OIDC_MFA_AMR_VALUES: z.string().default("otp mfa hwk swk"),
    STAFF_IDLE_TIMEOUT_MINUTES: z.coerce.number().int().min(1).max(240).default(15),
    PATIENT_IDLE_TIMEOUT_MINUTES: z.coerce.number().int().min(1).max(240).default(30),
    SESSION_ABSOLUTE_HOURS: z.coerce.number().int().min(1).max(24).default(12),
    LOCKOUT_THRESHOLD: z.coerce.number().int().min(3).max(20).default(5),
    LOCKOUT_MINUTES: z.coerce.number().int().min(1).max(1440).default(15),
    BREAK_GLASS_MINUTES: z.coerce.number().int().min(5).max(480).default(60),
    MFA_ISSUER_NAME: z.string().default("CareGrid EHR"),
    /** scrypt cost; only lowered in tests. */
    PASSWORD_SCRYPT_N: z.coerce
      .number()
      .int()
      .default(2 ** 17),
    TRUST_PROXY: z.coerce.boolean().default(false),
  })
  .superRefine((c, ctx) => {
    if (c.AUTH_MODE !== "local" && (!c.OIDC_ISSUER || !c.OIDC_AUDIENCE)) {
      ctx.addIssue({
        code: "custom",
        message: "OIDC_ISSUER and OIDC_AUDIENCE are required when AUTH_MODE uses OIDC",
      });
    }
    if (c.NODE_ENV === "production" && c.PASSWORD_SCRYPT_N < 2 ** 15) {
      ctx.addIssue({ code: "custom", message: "PASSWORD_SCRYPT_N too low for production" });
    }
  });

export type AppConfig = ReturnType<typeof loadConfig>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    // Never echo values: they may be secrets.
    const fields = parsed.error.issues.map((i) => `${i.path.join(".") || "(config)"}: ${i.message}`);
    throw new Error(`Invalid configuration:\n  ${fields.join("\n  ")}`);
  }
  const c = parsed.data;
  return {
    ...c,
    oidcMfaAcrValues: csv(c.OIDC_MFA_ACR_VALUES),
    oidcMfaAmrValues: csv(c.OIDC_MFA_AMR_VALUES),
  };
}

export const APP_CONFIG = Symbol("APP_CONFIG");
