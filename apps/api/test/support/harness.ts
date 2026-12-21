import { randomBytes } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { inject } from "vitest";
import { FieldCipher, generateTotp, LocalKeyManagementService } from "@caregrid/shared";
import { seedRelease1 } from "../../prisma/release1-seed.js";
import { seedClinicalWorkflow } from "../../prisma/clinical-seed.js";
import { seedFoundation } from "../../prisma/foundation-seed.js";
import { createApp } from "../../src/bootstrap.js";
import { loadConfig, type AppConfig } from "../../src/config/config.js";
import { PrismaClient } from "../../src/generated/prisma/client.js";

export const TEST_SCRYPT = { N: 2 ** 10, r: 8, p: 1 };
const kmsKey = inject("kmsKey");
const blindKey = inject("blindKey");

export function testConfig(overrides: Record<string, string> = {}): AppConfig {
  return loadConfig({
    NODE_ENV: "test",
    LOG_LEVEL: process.env.LOG_LEVEL ?? "silent",
    DATABASE_URL: inject("appUrl"),
    SESSION_SIGNING_KEY: randomBytes(48).toString("base64"),
    LOCAL_KMS_MASTER_KEYS: `test:${kmsKey}`,
    BLIND_INDEX_KEY: blindKey,
    PASSWORD_SCRYPT_N: String(TEST_SCRYPT.N),
    ...overrides,
  });
}

export function cipher(): FieldCipher {
  return new FieldCipher(
    LocalKeyManagementService.fromEnv(`test:${kmsKey}`),
    Buffer.from(blindKey, "base64"),
  );
}

export function ownerClient(): PrismaClient {
  return new PrismaClient({ adapter: new PrismaPg({ connectionString: inject("ownerUrl") }) });
}

export async function seed(opts: { release1?: boolean } = {}): Promise<void> {
  const db = ownerClient();
  try {
    await seedFoundation(db, cipher(), TEST_SCRYPT);
    if (opts.release1) {
      await seedRelease1(db);
      await seedClinicalWorkflow(db);
    }
  } finally {
    await db.$disconnect();
  }
}

export async function startApp(overrides: Record<string, string> = {}): Promise<INestApplication> {
  const app = await createApp(testConfig(overrides));
  await app.init();
  return app;
}

export function pgPool(kind: "appUrl" | "ownerUrl" | "superUrl"): pg.Pool {
  return new pg.Pool({ connectionString: inject(kind), max: 4 });
}

export async function resetTotpReplayGuard(userId: string): Promise<void> {
  const pool = pgPool("ownerUrl");
  try {
    await pool.query("UPDATE mfa_factors SET last_used_counter = NULL WHERE user_id = $1", [userId]);
  } finally {
    await pool.end();
  }
}

export const currentTotp = (secret: string) => generateTotp(secret, Date.now());
