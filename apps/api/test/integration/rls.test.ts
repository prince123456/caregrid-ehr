/**
 * Database-level proofs (spec §14): Row-Level Security makes cross-tenant reads and writes fail
 * even when the application forgets a WHERE clause, the audit log is append-only and tamper
 * evident, and clinical rows cannot be hard-deleted.
 *
 * These tests talk to PostgreSQL directly as the runtime role `caregrid_app`, bypassing all
 * application code, so they prove the database itself enforces isolation.
 */
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chainHash, GENESIS_HASH } from "@caregrid/shared";
import { IDS, PATIENTS, USERS } from "../../prisma/foundation-seed.js";
import { pgPool, seed } from "../support/harness.js";

const SUMMIT = IDS.orgs.summit;
const LAKESIDE = IDS.orgs.lakeside;

let app: pg.Pool;
let owner: pg.Pool;
let superuser: pg.Pool;

interface Ctx {
  user?: string;
  org?: string;
  platform?: boolean;
  authn?: boolean;
}

/** Runs `fn` in a transaction as caregrid_app with the given RLS context. Always rolls back. */
async function asApp<T>(ctx: Ctx, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await app.connect();
  try {
    await c.query("BEGIN");
    await c.query(
      `SELECT set_config('app.user_id', $1, true), set_config('app.org_id', $2, true),
              set_config('app.platform', $3, true), set_config('app.authn', $4, true)`,
      [ctx.user ?? "", ctx.org ?? "", ctx.platform ? "on" : "", ctx.authn ? "on" : ""],
    );
    return await fn(c);
  } finally {
    await c.query("ROLLBACK").catch(() => undefined);
    c.release();
  }
}

beforeAll(async () => {
  await seed();
  app = pgPool("appUrl");
  owner = pgPool("ownerUrl");
  superuser = pgPool("superUrl");
});

afterAll(async () => {
  await Promise.all([app?.end(), owner?.end(), superuser?.end()]);
});

describe("runtime role", () => {
  it("is not superuser, cannot bypass RLS and owns no tables", async () => {
    const { rows } = await app.query(
      `SELECT rolsuper, rolbypassrls,
              (SELECT count(*)::int FROM pg_tables WHERE schemaname = 'public' AND tableowner = current_user) AS owned
       FROM pg_roles WHERE rolname = current_user`,
    );
    expect(rows[0]).toEqual({ rolsuper: false, rolbypassrls: false, owned: 0 });
  });

  it("every application table has RLS enabled", async () => {
    const { rows } = await owner.query(
      `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r' AND NOT c.relrowsecurity
         AND c.relname NOT IN ('_prisma_migrations', 'audit_chain_head')`,
    );
    expect(rows).toEqual([]);
  });

  it("has no access to migration bookkeeping or the audit chain head", async () => {
    await expect(app.query("SELECT * FROM _prisma_migrations")).rejects.toThrow(/permission denied/);
    await expect(app.query("SELECT * FROM audit_chain_head")).rejects.toThrow(/permission denied/);
  });
});

describe("tenant isolation (cross-tenant reads and writes fail)", () => {
  it("without any context, no PHI is visible", async () => {
    const n = await asApp(
      {},
      async (c) => (await c.query("SELECT count(*)::int AS n FROM patients")).rows[0].n,
    );
    expect(n).toBe(0);
  });

  it("an organization context sees only its own patients, even with no WHERE clause", async () => {
    const ids = await asApp(
      { org: SUMMIT },
      async (c) => (await c.query("SELECT id, organization_id FROM patients")).rows,
    );
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.every((r) => r.organization_id === SUMMIT)).toBe(true);
    expect(ids.map((r) => r.id)).not.toContain(PATIENTS.lakesidePt.id);
  });

  it("cannot read another tenant's patient by primary key", async () => {
    const rows = await asApp(
      { org: SUMMIT },
      async (c) => (await c.query("SELECT * FROM patients WHERE id = $1", [PATIENTS.lakesidePt.id])).rows,
    );
    expect(rows).toEqual([]);
  });

  it("cannot read another tenant's care relationships, break-glass events or audit trail", async () => {
    const counts = await asApp({ org: LAKESIDE }, async (c) => {
      const cr = await c.query(
        "SELECT count(*)::int AS n FROM care_relationships WHERE organization_id = $1",
        [SUMMIT],
      );
      const ae = await c.query("SELECT count(*)::int AS n FROM audit_events WHERE organization_id = $1", [
        SUMMIT,
      ]);
      return [cr.rows[0].n, ae.rows[0].n];
    });
    expect(counts).toEqual([0, 0]);
  });

  it("cannot insert a row into another tenant", async () => {
    await expect(
      asApp({ org: SUMMIT }, (c) =>
        c.query(
          `INSERT INTO patients (id, organization_id, mrn, given_name, family_name, birth_date, updated_at)
           VALUES (gen_random_uuid(), $1, 'X-1', 'Test', 'Patient', '2000-01-01', now())`,
          [LAKESIDE],
        ),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it("cannot move a row into another tenant", async () => {
    await expect(
      asApp({ org: SUMMIT }, (c) =>
        c.query("UPDATE patients SET organization_id = $1 WHERE id = $2", [LAKESIDE, PATIENTS.alvarez.id]),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it("updates against another tenant's rows silently match nothing", async () => {
    const res = await asApp({ org: SUMMIT }, (c) =>
      c.query("UPDATE patients SET given_name = 'Hacked' WHERE id = $1", [PATIENTS.lakesidePt.id]),
    );
    expect(res.rowCount).toBe(0);
  });

  it("platform scope (Super Admin) sees organizations but zero PHI", async () => {
    const [orgs, patients] = await asApp({ platform: true, user: USERS.superAdmin.id }, async (c) => [
      (await c.query("SELECT count(*)::int AS n FROM organizations")).rows[0].n,
      (await c.query("SELECT count(*)::int AS n FROM patients")).rows[0].n,
    ]);
    expect(orgs).toBeGreaterThanOrEqual(2); // other test files may onboard more organizations
    expect(patients).toBe(0);
  });

  it("context settings are transaction-local and do not leak through pooled connections", async () => {
    const c = await app.connect();
    try {
      await c.query("BEGIN");
      await c.query("SELECT set_config('app.org_id', $1, true)", [SUMMIT]);
      expect((await c.query("SELECT count(*)::int AS n FROM patients")).rows[0].n).toBeGreaterThan(0);
      await c.query("COMMIT");
      expect((await c.query("SELECT count(*)::int AS n FROM patients")).rows[0].n).toBe(0);
    } finally {
      c.release();
    }
  });
});

describe("credentials and sessions are private to their owner", () => {
  it("one user cannot see another user's MFA factors", async () => {
    const rows = await asApp(
      { user: USERS.patel.id },
      async (c) => (await c.query("SELECT user_id FROM mfa_factors")).rows,
    );
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.user_id === USERS.patel.id)).toBe(true);
  });

  it("login challenges are invisible outside the authentication service", async () => {
    await owner.query(
      "INSERT INTO login_challenges (id, user_id, purpose, token_hash, expires_at) VALUES (gen_random_uuid(), $1, 'MFA_VERIFY', $2, now() + interval '5 minutes')",
      [USERS.patel.id, `rls-test-${Date.now()}`],
    );
    const asUser = await asApp(
      { user: USERS.patel.id },
      async (c) => (await c.query("SELECT count(*)::int AS n FROM login_challenges")).rows[0].n,
    );
    const asAuthn = await asApp(
      { authn: true },
      async (c) => (await c.query("SELECT count(*)::int AS n FROM login_challenges")).rows[0].n,
    );
    expect(asUser).toBe(0);
    expect(asAuthn).toBeGreaterThan(0);
  });

  it("users are only visible within organizations where they hold roles", async () => {
    const visible = await asApp({ org: LAKESIDE, user: USERS.lakesideAdmin.id }, async (c) =>
      (await c.query("SELECT id FROM users")).rows.map((r) => r.id),
    );
    expect(visible).toContain(USERS.okafor.id); // works at both organizations
    expect(visible).not.toContain(USERS.patel.id); // Summit only
  });
});

describe("no hard deletes", () => {
  it("the runtime role has no DELETE privilege on any table", async () => {
    const { rows } = await owner.query(
      "SELECT table_name FROM information_schema.role_table_grants WHERE grantee = 'caregrid_app' AND privilege_type IN ('DELETE', 'TRUNCATE')",
    );
    expect(rows).toEqual([]);
  });

  it("even the schema owner cannot hard-delete a patient", async () => {
    await expect(owner.query("DELETE FROM patients WHERE id = $1", [PATIENTS.edUnknown.id])).rejects.toThrow(
      /not permitted/,
    );
  });

  it("every patient change is captured in history with the acting user", async () => {
    await asApp({ org: SUMMIT, user: USERS.frontDesk.id }, async (c) => {
      await c.query("UPDATE patients SET given_name = given_name || '' WHERE id = $1", [PATIENTS.alvarez.id]);
      const h = await c.query(
        "SELECT operation, changed_by FROM patients_history WHERE patient_id = $1 ORDER BY history_id DESC LIMIT 1",
        [PATIENTS.alvarez.id],
      );
      expect(h.rows[0]).toEqual({ operation: "UPDATE", changed_by: USERS.frontDesk.id });
    });
  });
});

describe("audit log: append-only and hash-chained", () => {
  async function append(org: string | null, action = "READ") {
    const c = await app.connect();
    try {
      await c.query("BEGIN");
      await c.query("SELECT set_config('app.org_id', $1, true)", [org ?? ""]);
      await c.query(
        "INSERT INTO audit_events (id, organization_id, action, outcome) VALUES (gen_random_uuid(), $1, $2::\"AuditAction\", 'SUCCESS')",
        [org, action],
      );
      await c.query("COMMIT");
    } finally {
      c.release();
    }
  }

  async function verify() {
    return (await app.query("SELECT * FROM audit_verify_chain()")).rows[0] as {
      first_broken_seq: string | null;
      rows_checked: string;
      head_seq: string;
    };
  }

  it("links every event to the previous one, across tenants, with the documented hash", async () => {
    await append(SUMMIT);
    await append(LAKESIDE);
    await append(null, "LOGIN");
    const { rows } = await owner.query(
      "SELECT seq, prev_hash, hash, audit_payload(a) AS payload FROM audit_events a ORDER BY seq",
    );
    let prev = GENESIS_HASH;
    for (const r of rows) {
      expect(r.prev_hash).toBe(prev);
      expect(r.hash).toBe(chainHash(prev, r.payload)); // independent recomputation in TypeScript
      prev = r.hash;
    }
    expect((await verify()).first_broken_seq).toBeNull();
  });

  it("assigns gap-free sequence numbers under concurrent writers", async () => {
    await Promise.all(Array.from({ length: 20 }, (_, i) => append(i % 2 ? SUMMIT : LAKESIDE)));
    expect((await verify()).first_broken_seq).toBeNull();
  });

  it("rejects UPDATE, DELETE and TRUNCATE from the app and from the owner", async () => {
    await expect(
      asApp({ org: SUMMIT }, (c) => c.query("UPDATE audit_events SET reason = 'x'")),
    ).rejects.toThrow(/permission denied/);
    await expect(asApp({ org: SUMMIT }, (c) => c.query("DELETE FROM audit_events"))).rejects.toThrow(
      /permission denied/,
    );
    await expect(owner.query("UPDATE audit_events SET reason = 'x'")).rejects.toThrow(/not permitted/);
    await expect(owner.query("DELETE FROM audit_events")).rejects.toThrow(/not permitted/);
    await expect(owner.query("TRUNCATE audit_events")).rejects.toThrow(/not permitted/);
  });

  it("clients cannot forge the hash, sequence or timestamp", async () => {
    const c = await app.connect();
    try {
      await c.query("BEGIN");
      const r = await c
        .query(
          `INSERT INTO audit_events (id, seq, occurred_at, organization_id, action, outcome, prev_hash, hash)
         VALUES (gen_random_uuid(), 999999, '2001-01-01', NULL, 'LOGIN', 'SUCCESS', repeat('a', 64), repeat('b', 64))
         RETURNING seq, occurred_at, hash`,
        )
        .catch((e: Error) => e);
      // RETURNING needs SELECT rights on an org-less row outside platform scope; either way verify the stored row.
      await c.query("COMMIT").catch(() => undefined);
      void r;
    } finally {
      c.release();
    }
    const { rows } = await owner.query(
      "SELECT seq, occurred_at, hash FROM audit_events ORDER BY seq DESC LIMIT 1",
    );
    expect(Number(rows[0].seq)).toBeLessThan(999999);
    expect(new Date(rows[0].occurred_at).getUTCFullYear()).toBeGreaterThan(2001);
    expect(rows[0].hash).not.toBe("b".repeat(64));
    expect((await verify()).first_broken_seq).toBeNull();
  });

  it("detects tampering by a superuser who bypasses the triggers", async () => {
    const before = await verify();
    expect(before.first_broken_seq).toBeNull();
    const s = await superuser.connect();
    try {
      await s.query("ALTER TABLE audit_events DISABLE TRIGGER audit_events_immutable");
      const original = (await s.query("SELECT reason FROM audit_events WHERE seq = 2")).rows[0].reason;
      await s.query("UPDATE audit_events SET reason = 'covered up' WHERE seq = 2");
      expect((await verify()).first_broken_seq).toBe("2");
      await s.query("UPDATE audit_events SET reason = $1 WHERE seq = 2", [original]);
      expect((await verify()).first_broken_seq).toBeNull();

      // Truncating the tail is detected against the chain head.
      const last = (await s.query("SELECT max(seq) AS m FROM audit_events")).rows[0].m;
      await s.query("CREATE TEMP TABLE saved_tail AS SELECT * FROM audit_events WHERE seq = $1", [last]);
      await s.query("DELETE FROM audit_events WHERE seq = $1", [last]);
      expect((await verify()).first_broken_seq).toBe(String(last));
      await s.query("ALTER TABLE audit_events DISABLE TRIGGER audit_events_link");
      await s.query("INSERT INTO audit_events SELECT * FROM saved_tail");
      await s.query("ALTER TABLE audit_events ENABLE TRIGGER audit_events_link");
      expect((await verify()).first_broken_seq).toBeNull();
    } finally {
      await s.query("ALTER TABLE audit_events ENABLE TRIGGER audit_events_immutable");
      await s.query("ALTER TABLE audit_events ENABLE TRIGGER audit_events_link");
      s.release();
    }
  });
});
