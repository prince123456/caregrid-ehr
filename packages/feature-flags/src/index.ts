/**
 * Feature-flag evaluation shared by the API (enforcement: 403 FEATURE_DISABLED) and the web apps
 * (hiding UI). One function, so the UI and the API can never disagree about a flag.
 *
 * Resolution (spec §4): kill switch → most specific override USER > ROLE > FACILITY > ORGANIZATION
 * > PLATFORM → the flag's default. A flag is on only if every ancestor is also on.
 */

export type FlagScope = "PLATFORM" | "ORGANIZATION" | "FACILITY" | "ROLE" | "USER";

export interface FlagDefinition {
  key: string;
  parentKey: string | null;
  defaultOn: boolean;
  killed: boolean;
}

export interface FlagOverride {
  flagKey: string;
  scope: FlagScope;
  scopeId: string | null;
  enabled: boolean;
}

export interface FlagContext {
  userId?: string | null;
  roles?: readonly string[];
  facilityId?: string | null;
  organizationId?: string | null;
}

export type FlagSource = "KILLED" | "PARENT_OFF" | FlagScope | "DEFAULT" | "UNKNOWN";

export interface FlagResult {
  key: string;
  enabled: boolean;
  source: FlagSource;
}

const PRECEDENCE: FlagScope[] = ["USER", "ROLE", "FACILITY", "ORGANIZATION", "PLATFORM"];

function matches(o: FlagOverride, ctx: FlagContext): boolean {
  switch (o.scope) {
    case "PLATFORM":
      return true;
    case "ORGANIZATION":
      return o.scopeId !== null && o.scopeId === ctx.organizationId;
    case "FACILITY":
      return o.scopeId !== null && o.scopeId === ctx.facilityId;
    case "ROLE":
      return o.scopeId !== null && (ctx.roles ?? []).includes(o.scopeId);
    case "USER":
      return o.scopeId !== null && o.scopeId === ctx.userId;
  }
}

export class FlagSet {
  private readonly defs: Map<string, FlagDefinition>;
  private readonly overrides: Map<string, FlagOverride[]>;

  constructor(definitions: readonly FlagDefinition[], overrides: readonly FlagOverride[]) {
    this.defs = new Map(definitions.map((d) => [d.key, d]));
    this.overrides = new Map();
    for (const o of overrides) {
      const list = this.overrides.get(o.flagKey) ?? [];
      list.push(o);
      this.overrides.set(o.flagKey, list);
    }
  }

  evaluate(key: string, ctx: FlagContext, seen: Set<string> = new Set()): FlagResult {
    const def = this.defs.get(key);
    if (!def) return { key, enabled: false, source: "UNKNOWN" };
    if (def.killed) return { key, enabled: false, source: "KILLED" };
    if (def.parentKey && !seen.has(def.parentKey)) {
      seen.add(key);
      if (!this.evaluate(def.parentKey, ctx, seen).enabled)
        return { key, enabled: false, source: "PARENT_OFF" };
    }
    const applicable = (this.overrides.get(key) ?? []).filter((o) => matches(o, ctx));
    for (const scope of PRECEDENCE) {
      const hit = applicable.filter((o) => o.scope === scope);
      if (hit.length > 0) {
        // Several role overrides can match one user: any explicit "off" wins (fail closed).
        return { key, enabled: hit.every((o) => o.enabled), source: scope };
      }
    }
    return { key, enabled: def.defaultOn, source: "DEFAULT" };
  }

  evaluateAll(ctx: FlagContext): Record<string, FlagResult> {
    return Object.fromEntries([...this.defs.keys()].map((k) => [k, this.evaluate(k, ctx)]));
  }

  /** Keys that are switched off as a side effect when `key` is turned off (for the console warning). */
  descendants(key: string): string[] {
    const out: string[] = [];
    for (const d of this.defs.values()) {
      if (d.parentKey === key) out.push(d.key, ...this.descendants(d.key));
    }
    return out;
  }
}
