import { AsyncLocalStorage } from "node:async_hooks";
import type { Role } from "@caregrid/shared";

export interface Principal {
  userId: string;
  sessionId: string;
  kind: "STAFF" | "PATIENT" | "PROXY" | "INTERPRETER";
  isPlatformAdmin: boolean;
  mfaVerified: boolean;
  /** Seconds since the previous request on this session (for per-facility idle timeouts). */
  idleSeconds: number;
}

export interface TenantScope {
  /** null = platform scope (Super Admin only). */
  organizationId: string | null;
  facilityId: string | null;
  roles: Role[];
  /** Facilities in the active organization where the user holds any role. */
  affiliatedFacilityIds: string[];
}

export interface RequestContext {
  requestId: string;
  ipAddress: string | null;
  userAgent: string | null;
  principal?: Principal;
  tenant?: TenantScope;
  /** Audit details accumulated while handling the request (patient, flags, metadata). */
  audit: {
    patientId?: string;
    resourceId?: string;
    flags: Set<string>;
    metadata: Record<string, unknown>;
    /** Set when a service already wrote the definitive audit event for this request. */
    handled?: boolean;
  };
}

const storage = new AsyncLocalStorage<RequestContext>();

export const RequestContextStore = {
  run<T>(ctx: RequestContext, fn: () => T): T {
    return storage.run(ctx, fn);
  },
  get(): RequestContext | undefined {
    return storage.getStore();
  },
  require(): RequestContext {
    const ctx = storage.getStore();
    if (!ctx) throw new Error("No request context");
    return ctx;
  },
};
