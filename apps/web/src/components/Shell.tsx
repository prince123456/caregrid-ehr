"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import {
  api,
  clearSession,
  has,
  readSession,
  rolesIn,
  setContext,
  CLINICIAN,
  type Ctx,
  type Me,
} from "@/lib/api";

interface ShellState {
  me: Me;
  ctx: Ctx;
  roles: string[];
  features: Record<string, { enabled: boolean }>;
  demo: boolean;
}

const ShellCtx = createContext<ShellState | null>(null);
export const useShell = () => {
  const s = useContext(ShellCtx);
  if (!s) throw new Error("useShell outside Shell");
  return s;
};

interface Option {
  key: string;
  label: string;
  ctx: Ctx;
}

function contextOptions(
  me: Me,
  orgFacilities: Record<string, Array<{ id: string; name: string }>>,
): Option[] {
  const out: Option[] = [];
  if (me.user.isPlatformAdmin)
    out.push({
      key: "platform",
      label: "Platform (Super Admin)",
      ctx: { organizationId: null, organizationName: "Platform", facilityId: null },
    });
  for (const c of me.contexts) {
    const orgWide = c.roles.some((r) => r.facilityId === null);
    if (orgWide) {
      out.push({
        key: `${c.organizationId}:`,
        label: `${c.organizationName} · All facilities`,
        ctx: { organizationId: c.organizationId, organizationName: c.organizationName, facilityId: null },
      });
      for (const f of orgFacilities[c.organizationId] ?? [])
        out.push({
          key: `${c.organizationId}:${f.id}`,
          label: `${c.organizationName} · ${f.name}`,
          ctx: { organizationId: c.organizationId, organizationName: c.organizationName, facilityId: f.id },
        });
    } else {
      const seen = new Set<string>();
      for (const r of c.roles as Array<{ facilityId: string | null; facilityName?: string | null }>) {
        if (!r.facilityId || seen.has(r.facilityId)) continue;
        seen.add(r.facilityId);
        out.push({
          key: `${c.organizationId}:${r.facilityId}`,
          label: `${c.organizationName} · ${r.facilityName ?? "Facility"}`,
          ctx: {
            organizationId: c.organizationId,
            organizationName: c.organizationName,
            facilityId: r.facilityId,
          },
        });
      }
    }
  }
  return out;
}

export function Shell({ active, children }: { active: string; children: React.ReactNode }) {
  const [state, setState] = useState<ShellState | null>(null);
  const [options, setOptions] = useState<Option[]>([]);
  const [warn, setWarn] = useState(false);
  const lastActivity = useRef(Date.now());

  const load = useCallback(async () => {
    const s = readSession();
    if (!s?.token) {
      window.location.replace("/");
      return;
    }
    const me = await api<Me>("GET", "/auth/me");
    const orgFacilities: Record<string, Array<{ id: string; name: string }>> = {};
    let ctx = s.ctx ?? { organizationId: null, organizationName: "Platform", facilityId: null };
    for (const c of me.contexts) {
      if (c.roles.some((r) => r.facilityId === null)) {
        try {
          // Facilities are listed in the org context (org-wide roles need no facility).
          const prev = readSession()!.ctx;
          setContext({
            organizationId: c.organizationId,
            organizationName: c.organizationName,
            facilityId: null,
          });
          orgFacilities[c.organizationId] = await api("GET", "/facilities");
          setContext(prev ?? ctx);
        } catch {
          /* role without facility read */
        }
      }
    }
    const opts = contextOptions(me, orgFacilities);
    if (
      !opts.some((o) => o.ctx.organizationId === ctx.organizationId && o.ctx.facilityId === ctx.facilityId) &&
      opts[0]
    ) {
      ctx = opts[0].ctx;
      setContext(ctx);
    }
    const [features, demo] = await Promise.all([
      api<Record<string, { enabled: boolean }>>("GET", "/me/features").catch(() => ({})),
      api<{ enabled: boolean }>("GET", "/demo").catch(() => ({ enabled: false })),
    ]);
    setOptions(opts);
    setState({ me, ctx, roles: rolesIn(me, ctx), features, demo: demo.enabled });
  }, []);

  useEffect(() => {
    load().catch(() => undefined);
  }, [load]);

  // Idle timeout warning (the server enforces the actual timeout).
  useEffect(() => {
    const idle = (readSession()?.idleSeconds ?? 900) * 1000;
    const bump = () => {
      lastActivity.current = Date.now();
      setWarn(false);
    };
    window.addEventListener("pointerdown", bump);
    window.addEventListener("keydown", bump);
    const t = window.setInterval(() => {
      const since = Date.now() - lastActivity.current;
      if (since > idle) logout(true);
      else if (since > idle - 60_000) setWarn(true);
    }, 5000);
    return () => {
      window.removeEventListener("pointerdown", bump);
      window.removeEventListener("keydown", bump);
      window.clearInterval(t);
    };
  }, []);

  async function logout(expired = false) {
    try {
      await api("POST", "/auth/logout", undefined, { noContext: true });
    } catch {
      /* already gone */
    }
    clearSession();
    window.location.href = expired ? "/?expired=1" : "/";
  }

  function switchTo(key: string) {
    const o = options.find((x) => x.key === key);
    if (!o) return;
    setContext(o.ctx);
    window.location.href = "/app/";
  }

  if (!state) return <div className="empty">Loading…</div>;
  const { roles, ctx, me } = state;
  const clinician = has(roles, ...CLINICIAN);
  const nav: Array<[string, string, boolean]> = [
    ["home", "/app/", true],
    ["schedule", "/app/schedule/", has(roles, ...CLINICIAN, "FRONT_DESK", "SCHEDULER", "ORG_ADMIN")],
    ["patients", "/app/patients/", has(roles, ...CLINICIAN, "FRONT_DESK", "SCHEDULER", "BILLING_SPECIALIST")],
    ["admin", "/app/admin/", has(roles, "ORG_ADMIN", "FACILITY_ADMIN", "SUPER_ADMIN")],
    [
      "compliance",
      "/app/compliance/",
      has(roles, "COMPLIANCE_OFFICER", "SUPER_ADMIN") || (clinician && has(roles, "PHYSICIAN")),
    ],
    ["interop", "/app/interop/", has(roles, ...CLINICIAN, "COMPLIANCE_OFFICER")],
  ];
  const labels: Record<string, string> = {
    home: "Home",
    schedule: "Schedule",
    patients: "Patients",
    admin: "Admin",
    compliance: "Audit & eCR",
    interop: "FHIR API",
  };
  const currentKey =
    options.find((o) => o.ctx.organizationId === ctx.organizationId && o.ctx.facilityId === ctx.facilityId)
      ?.key ?? "";

  return (
    <ShellCtx.Provider value={state}>
      {state.demo && (
        <div className="demo-banner">
          Demo environment with synthetic patients only. Do not enter real patient information.
        </div>
      )}
      <header className="topbar">
        <a className="logo" href="/app/">
          <span>C</span>CareGrid
        </a>
        <nav>
          {nav
            .filter((n) => n[2])
            .map(([k, href]) => (
              <a key={k} href={href} className={active === k ? "active" : ""}>
                {labels[k]}
              </a>
            ))}
        </nav>
        <select
          aria-label="Organization and facility"
          value={currentKey}
          onChange={(e) => switchTo(e.target.value)}
        >
          {options.map((o) => (
            <option key={o.key} value={o.key}>
              {o.label}
            </option>
          ))}
        </select>
        <div className="who">
          <div>{me.user.displayName}</div>
          <div style={{ opacity: 0.75 }}>
            {roles.map((r) => r.replaceAll("_", " ").toLowerCase()).join(", ") || "no role here"}
          </div>
        </div>
        <button className="btn sm" onClick={() => logout()}>
          Sign out
        </button>
      </header>
      {warn && (
        <div className="alert warn" style={{ margin: 0, borderRadius: 0, textAlign: "center" }}>
          You will be signed out in a minute for inactivity. Move the mouse or press a key to stay signed in.
        </div>
      )}
      <main className="page">{children}</main>
    </ShellCtx.Provider>
  );
}

export function ErrorNote({ error }: { error: string | null }) {
  return error ? <div className="alert bad">{error}</div> : null;
}

export function Modal({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={title}>
        <div className="row between" style={{ marginBottom: 12 }}>
          <h2 style={{ margin: 0 }}>{title}</h2>
          <button className="btn ghost sm" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
