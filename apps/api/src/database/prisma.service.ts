import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { PrismaPg } from "@prisma/adapter-pg";
import { APP_CONFIG, type AppConfig } from "../config/config.js";
import { RequestContextStore } from "../common/request-context.js";
import { PrismaClient, type Prisma } from "../generated/prisma/client.js";

export type Tx = Prisma.TransactionClient;

export interface DbSettings {
  userId?: string | null;
  organizationId?: string | null;
  facilityId?: string | null;
  platform?: boolean;
  authn?: boolean;
}

/**
 * The only way application code reaches the database. Every unit of work runs in a transaction
 * that first sets the RLS context (transaction-local, so pooled connections never leak a tenant).
 */
@Injectable()
export class PrismaService implements OnModuleInit, OnModuleDestroy {
  private readonly client: PrismaClient;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.client = new PrismaClient({ adapter: new PrismaPg({ connectionString: config.DATABASE_URL }) });
  }

  async onModuleInit() {
    await this.client.$connect();
    await this.assertLeastPrivilege();
  }

  async onModuleDestroy() {
    await this.client.$disconnect();
  }

  /**
   * Refuses to run if the runtime role could bypass RLS: superuser, BYPASSRLS, or owner of the
   * tables (owners are exempt from non-forced policies).
   */
  async assertLeastPrivilege(): Promise<void> {
    const rows = await this.client.$queryRaw<
      Array<{ rolsuper: boolean; rolbypassrls: boolean; owned: bigint }>
    >`
      SELECT r.rolsuper, r.rolbypassrls,
             (SELECT count(*) FROM pg_tables t WHERE t.schemaname = 'public' AND t.tableowner = current_user) AS owned
      FROM pg_roles r WHERE r.rolname = current_user`;
    const me = rows[0];
    if (!me || me.rolsuper || me.rolbypassrls || Number(me.owned) > 0) {
      throw new Error(
        "Refusing to start: DATABASE_URL must use the restricted caregrid_app role (no superuser, no BYPASSRLS, owns no tables).",
      );
    }
  }

  async withContext<T>(settings: DbSettings, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.client.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT
        set_config('app.user_id', ${settings.userId ?? ""}, true),
        set_config('app.org_id', ${settings.organizationId ?? ""}, true),
        set_config('app.facility_id', ${settings.facilityId ?? ""}, true),
        set_config('app.platform', ${settings.platform ? "on" : ""}, true),
        set_config('app.authn', ${settings.authn ? "on" : ""}, true)`;
      return fn(tx);
    });
  }

  /** Runs with the current request's user and tenant scope. */
  tenant<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    const ctx = RequestContextStore.require();
    if (!ctx.principal || !ctx.tenant)
      throw new Error("tenant() called without an authenticated tenant scope");
    return this.withContext(
      {
        userId: ctx.principal.userId,
        organizationId: ctx.tenant.organizationId,
        facilityId: ctx.tenant.facilityId,
        platform: ctx.tenant.organizationId === null && ctx.principal.isPlatformAdmin,
      },
      fn,
    );
  }

  /** Runs as the current user only (own sessions, MFA factors, role assignments). */
  self<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    const ctx = RequestContextStore.require();
    if (!ctx.principal) throw new Error("self() called without a principal");
    return this.withContext({ userId: ctx.principal.userId }, fn);
  }

  /** Authentication service only: credential and session lookups before a user is known. */
  authn<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.withContext({ authn: true }, fn);
  }

  async ping(): Promise<boolean> {
    await this.client.$queryRaw`SELECT 1`;
    return true;
  }
}
