import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { createLogger, FieldCipher, LocalKeyManagementService } from "@caregrid/shared";
import { PrismaClient } from "../src/generated/prisma/client.js";
import { DEMO_PASSWORD, DEMO_TOTP_SECRET, seedFoundation, USERS } from "./foundation-seed.js";
import { seedRelease1 } from "./release1-seed.js";
import { seedClinicalWorkflow } from "./clinical-seed.js";

const log = createLogger({ name: "seed" });

async function main() {
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url) throw new Error("MIGRATION_DATABASE_URL is required (seed runs as the schema owner)");
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  const cipher = new FieldCipher(
    LocalKeyManagementService.fromEnv(process.env.LOCAL_KMS_MASTER_KEYS ?? ""),
    Buffer.from(process.env.BLIND_INDEX_KEY ?? "", "base64"),
  );
  try {
    await seedFoundation(db, cipher);
    await seedRelease1(db);
    await seedClinicalWorkflow(db);
  } finally {
    await db.$disconnect();
  }
  log.info({ users: Object.keys(USERS).length }, "seed complete");
  // Demo credentials are printed for local use only; they are synthetic and not PHI.
  process.stdout.write(
    `\nDemo password for all personas: ${DEMO_PASSWORD}\nDemo TOTP secret: ${DEMO_TOTP_SECRET} (run: pnpm --filter @caregrid/api totp)\n`,
  );
}

main().catch((err: unknown) => {
  log.fatal({ err }, "seed failed");
  process.exit(1);
});
