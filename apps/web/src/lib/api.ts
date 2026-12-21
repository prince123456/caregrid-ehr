"use client";

export interface Ctx {
  organizationId: string | null;
  organizationName: string;
  facilityId: string | null;
}

export interface Me {
  user: { id: string; email: string; displayName: string; isPlatformAdmin: boolean };
  contexts: Array<{
    organizationId: string;
    organizationName: string;
    roles: Array<{ role: string; facilityId: string | null }>;
  }>;
  facilityIds: string[];
}

const KEY = "caregrid.session";

interface Stored {
  token: string;
  ctx: Ctx | null;
  idleSeconds: number;
}

export function readSession(): Stored | null {
  if (typeof window === "undefined") return null;
  const raw = window.sessionStorage.getItem(KEY);
  return raw ? (JSON.parse(raw) as Stored) : null;
}

export function saveSession(s: Stored) {
  window.sessionStorage.setItem(KEY, JSON.stringify(s));
}

export function setContext(ctx: Ctx) {
  const s = readSession();
  if (s) saveSession({ ...s, ctx });
}

export function clearSession() {
  window.sessionStorage.removeItem(KEY);
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly body: Record<string, unknown>,
  ) {
    super(message);
  }
}

/** Calls the API with the session token and the selected organization/facility. */
export async function api<T = unknown>(
  method: string,
  path: string,
  body?: unknown,
  opts: { noContext?: boolean } = {},
): Promise<T> {
  const s = readSession();
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (s?.token) headers.authorization = `Bearer ${s.token}`;
  if (s?.ctx && !opts.noContext) {
    if (s.ctx.organizationId) headers["x-organization-id"] = s.ctx.organizationId;
    if (s.ctx.facilityId) headers["x-facility-id"] = s.ctx.facilityId;
  }
  const res = await fetch(`/api/v1${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  const json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  if (res.status === 401 && path !== "/auth/login" && !path.startsWith("/auth/mfa")) {
    clearSession();
    window.location.href = "/?expired=1";
  }
  if (!res.ok) {
    const issues = Array.isArray(json.issues)
      ? (json.issues as Array<{ path: string; message: string }>)
          .map((i) => `${i.path}: ${i.message}`)
          .join("; ")
      : "";
    throw new ApiError(
      res.status,
      String(json.code ?? res.status),
      String(json.message ?? issues ?? "Request failed") || issues,
      json,
    );
  }
  return json as T;
}

export function rolesIn(me: Me | null, ctx: Ctx | null): string[] {
  if (!me || !ctx) return [];
  if (ctx.organizationId === null) return me.user.isPlatformAdmin ? ["SUPER_ADMIN"] : [];
  const c = me.contexts.find((x) => x.organizationId === ctx.organizationId);
  if (!c) return [];
  return [
    ...new Set(
      c.roles
        .filter((r) => r.facilityId === null || r.facilityId === ctx.facilityId || ctx.facilityId === null)
        .map((r) => r.role),
    ),
  ];
}

export const CLINICIAN = [
  "PHYSICIAN",
  "NURSE_PRACTITIONER",
  "PHYSICIAN_ASSISTANT",
  "BEHAVIORAL_HEALTH_CLINICIAN",
  "REGISTERED_NURSE",
  "MEDICAL_ASSISTANT",
];
export const has = (roles: string[], ...want: string[]) => roles.some((r) => want.includes(r));

export function fmtTime(iso: string | Date) {
  return new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}
export function fmtDate(iso: string | Date) {
  return new Date(iso).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
}
export function fmtDateTime(iso: string | Date) {
  return new Date(iso).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}
export const MODE_LABEL: Record<string, string> = {
  IN_PERSON: "In person",
  VIDEO: "Video",
  AUDIO_ONLY: "Audio only",
};
