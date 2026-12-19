/**
 * Integration-test database. Uses Testcontainers (postgres:16) by default; set
 * TEST_PG_ADMIN_URL=postgresql://postgres:...@host:5432/postgres to reuse an existing server (CI
 * service container or a local install). Either way a fresh database is created, migrations are
 * applied as the owner role, and the restricted app role is used by the code under test.
 */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import pg from "pg";
import type { TestProject } from "vitest/node";

const OWNER_PW = "owner_test_pw";
const APP_PW = "app_test_pw";

export default async function setup(project: TestProject) {
  let adminUrl = process.env.TEST_PG_ADMIN_URL;
  let stopContainer: (() => Promise<unknown>) | undefined;
  if (!adminUrl) {
    const { PostgreSqlContainer } = await import("@testcontainers/postgresql");
    const container = await new PostgreSqlContainer("postgres:16-alpine").start();
    adminUrl = container.getConnectionUri();
    stopContainer = () => container.stop();
  }

  const dbName = `caregrid_it_${randomBytes(4).toString("hex")}`;
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  for (const [role, pw, extra] of [
    ["caregrid_owner", OWNER_PW, ""],
    ["caregrid_app", APP_PW, "NOBYPASSRLS"],
  ] as const) {
    const exists = await admin.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [role]);
    if (exists.rowCount === 0) await admin.query(`CREATE ROLE ${role} LOGIN PASSWORD '${pw}' ${extra}`);
    else await admin.query(`ALTER ROLE ${role} PASSWORD '${pw}'`);
  }
  await admin.query(`CREATE DATABASE ${dbName} OWNER caregrid_owner`);
  await admin.end();

  const u = new URL(adminUrl);
  const at = (user: string, pw: string) => `postgresql://${user}:${pw}@${u.host}/${dbName}`;
  const ownerUrl = at("caregrid_owner", OWNER_PW);
  const appUrl = at("caregrid_app", APP_PW);
  const superUrl = new URL(adminUrl);
  superUrl.pathname = `/${dbName}`;

  execFileSync("npx", ["prisma", "migrate", "deploy"], {
    env: { ...process.env, MIGRATION_DATABASE_URL: ownerUrl },
    stdio: "pipe",
  });

  project.provide("ownerUrl", ownerUrl);
  project.provide("appUrl", appUrl);
  project.provide("superUrl", superUrl.toString());

  return async () => {
    const a = new pg.Client({ connectionString: adminUrl });
    await a.connect();
    await a.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    await a.end();
    await stopContainer?.();
  };
}

declare module "vitest" {
  export interface ProvidedContext {
    ownerUrl: string;
    appUrl: string;
    superUrl: string;
  }
}
