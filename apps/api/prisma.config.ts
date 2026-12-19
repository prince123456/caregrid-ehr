import "dotenv/config";
import { defineConfig, env } from "prisma/config";

// Migrations run as the schema owner. The API itself connects as the restricted `caregrid_app`
// role (no BYPASSRLS), so Row-Level Security applies to every query it makes.
export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations", seed: "tsx prisma/seed.ts" },
  datasource: { url: env("MIGRATION_DATABASE_URL") },
});
