"use client";

import { useState } from "react";
import { Shell, useShell, ErrorNote, Modal } from "@/components/Shell";
import { api, fmtDateTime } from "@/lib/api";
import { errMsg, useApi } from "@/lib/hooks";

interface UserRow {
  id: string;
  email: string;
  displayName: string;
  status: string;
  lastLoginAt: string | null;
  roles: Array<{ assignmentId: string; role: string; facilityId: string | null }>;
}
interface Facility {
  id: string;
  name: string;
  state: string;
}
interface Flag {
  key: string;
  description: string;
  parentKey: string | null;
  defaultOn: boolean;
  killed: boolean;
}
interface Override {
  id: string;
  flagKey: string;
  scope: string;
  scopeId: string | null;
  enabled: boolean;
  reason: string;
  createdAt: string;
}
interface Org {
  id: string;
  name: string;
  planTier: string;
  baaOnFile: boolean;
  status: string;
  facilities: Facility[];
}

const ROLES = [
  "PHYSICIAN",
  "NURSE_PRACTITIONER",
  "PHYSICIAN_ASSISTANT",
  "REGISTERED_NURSE",
  "MEDICAL_ASSISTANT",
  "BEHAVIORAL_HEALTH_CLINICIAN",
  "FRONT_DESK",
  "SCHEDULER",
  "BILLING_SPECIALIST",
  "MEDICAL_CODER",
  "LAB_TECH",
  "PHARMACIST",
  "FACILITY_ADMIN",
  "COMPLIANCE_OFFICER",
  "ORG_ADMIN",
];

function NewUser({
  facilities,
  onClose,
  onDone,
}: {
  facilities: Facility[];
  onClose: () => void;
  onDone: () => void;
}) {
  const [f, setF] = useState({
    email: "",
    displayName: "",
    role: "PHYSICIAN",
    facilityId: facilities[0]?.id ?? "",
  });
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ email: string; temporaryPassword: string } | null>(null);
  return (
    <Modal title="Add staff member" onClose={created ? onDone : onClose}>
      <ErrorNote error={error} />
      {created ? (
        <div>
          <div className="alert ok">
            Account created. Share the temporary password securely; it is shown only once. The user sets up
            two-step verification at first sign-in.
          </div>
          <dl className="kv">
            <dt>Email</dt>
            <dd>{created.email}</dd>
            <dt>Temporary password</dt>
            <dd className="mono">{created.temporaryPassword}</dd>
          </dl>
          <button className="btn primary" style={{ marginTop: 12 }} onClick={onDone}>
            Done
          </button>
        </div>
      ) : (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              setCreated(await api("POST", "/admin/users", { ...f, facilityId: f.facilityId || null }));
            } catch (err) {
              setError(errMsg(err));
            }
          }}
        >
          <div className="field">
            <label>Full name</label>
            <input
              value={f.displayName}
              onChange={(e) => setF({ ...f, displayName: e.target.value })}
              required
            />
          </div>
          <div className="field">
            <label>Work email</label>
            <input
              type="email"
              value={f.email}
              onChange={(e) => setF({ ...f, email: e.target.value })}
              required
            />
          </div>
          <div className="grid two" style={{ gap: 10 }}>
            <div className="field">
              <label>Role</label>
              <select value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}>
                {ROLES.map((r) => (
                  <option key={r} value={r}>
                    {r.replaceAll("_", " ").toLowerCase()}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>Facility</label>
              <select value={f.facilityId} onChange={(e) => setF({ ...f, facilityId: e.target.value })}>
                <option value="">All facilities (organization-wide)</option>
                {facilities.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <button className="btn primary">Create account</button>
        </form>
      )}
    </Modal>
  );
}

function Users() {
  const { data, error, reload } = useApi<UserRow[]>("/admin/users");
  const { data: facilities } = useApi<Facility[]>("/facilities");
  const [adding, setAdding] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const fname = (id: string | null) =>
    id ? (facilities?.find((f) => f.id === id)?.name ?? "Facility") : "All facilities";
  return (
    <div className="card flush">
      <div className="card-head">
        <h2>Staff and roles</h2>
        <button className="btn primary sm" onClick={() => setAdding(true)}>
          Add staff member
        </button>
      </div>
      <div style={{ padding: "0 12px" }}>
        <ErrorNote error={error ?? err} />
      </div>
      <table>
        <thead>
          <tr>
            <th>Name</th>
            <th>Email</th>
            <th>Roles</th>
            <th>Last sign-in</th>
          </tr>
        </thead>
        <tbody>
          {data?.map((u) => (
            <tr key={u.id}>
              <td>
                <b>{u.displayName}</b>
              </td>
              <td className="small">{u.email}</td>
              <td>
                {u.roles.map((r) => (
                  <span key={r.assignmentId} className="badge" style={{ marginRight: 4, marginBottom: 2 }}>
                    {r.role.replaceAll("_", " ").toLowerCase()} · {fname(r.facilityId)}{" "}
                    <button
                      className="btn ghost sm"
                      style={{ padding: 0 }}
                      title="Revoke"
                      onClick={async () => {
                        try {
                          await api("POST", `/admin/users/${u.id}/roles/${r.assignmentId}/revoke`);
                          await reload();
                        } catch (e) {
                          setErr(errMsg(e));
                        }
                      }}
                    >
                      ✕
                    </button>
                  </span>
                ))}
              </td>
              <td className="small muted">{u.lastLoginAt ? fmtDateTime(u.lastLoginAt) : "never"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {adding && facilities && (
        <NewUser
          facilities={facilities}
          onClose={() => setAdding(false)}
          onDone={() => {
            setAdding(false);
            void reload();
          }}
        />
      )}
    </div>
  );
}

function Flags({ platform }: { platform: boolean }) {
  const { ctx } = useShell();
  const { data, error, reload } = useApi<{ flags: Flag[]; overrides: Override[] }>("/admin/feature-flags");
  const { data: effective, reload: reloadEff } =
    useApi<Record<string, { enabled: boolean; source?: string }>>("/me/features");
  const [err, setErr] = useState<string | null>(null);
  async function override(key: string, enabled: boolean) {
    const reason = window.prompt(
      `Reason for turning ${enabled ? "on" : "off"} "${key}"${platform ? " for the whole platform" : ` for ${ctx.facilityId ? "this facility" : ctx.organizationName}`}?`,
    );
    if (!reason || reason.trim().length < 5)
      return setErr("A reason of at least 5 characters is required (it goes in the audit trail).");
    try {
      await api(
        "PUT",
        `/admin/feature-flags/${key}/override`,
        platform
          ? { scope: "PLATFORM", scopeId: null, enabled, reason }
          : ctx.facilityId
            ? { scope: "FACILITY", scopeId: ctx.facilityId, enabled, reason }
            : { scope: "ORGANIZATION", scopeId: ctx.organizationId, enabled, reason },
      );
      setErr(null);
      await Promise.all([reload(), reloadEff()]);
    } catch (e) {
      setErr(errMsg(e));
    }
  }
  async function kill(key: string, killed: boolean) {
    const reason = window.prompt(
      `${killed ? "Kill switch: disable" : "Restore"} "${key}" everywhere. Reason?`,
    );
    if (!reason || reason.trim().length < 5) return;
    try {
      await api("POST", `/admin/feature-flags/${key}/kill`, { killed, reason });
      await Promise.all([reload(), reloadEff()]);
    } catch (e) {
      setErr(errMsg(e));
    }
  }
  return (
    <div className="card flush">
      <div className="card-head">
        <h2>Feature flags</h2>
        <span className="small muted">
          {platform
            ? "Platform defaults and kill switches"
            : `Applies to ${ctx.facilityId ? "the selected facility" : "the whole organization"}`}
        </span>
      </div>
      <div style={{ padding: "0 12px" }}>
        <ErrorNote error={error ?? err} />
      </div>
      <table>
        <thead>
          <tr>
            <th>Feature</th>
            <th>Default</th>
            <th>Here</th>
            <th>Overrides</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {data?.flags.map((f) => {
            const on = effective?.[f.key]?.enabled;
            const ovs = data.overrides.filter((o) => o.flagKey === f.key);
            return (
              <tr key={f.key}>
                <td>
                  <b className="mono">{f.key}</b>
                  <div className="small muted">
                    {f.description}
                    {f.parentKey && ` · needs ${f.parentKey}`}
                  </div>
                </td>
                <td>{f.defaultOn ? "on" : "off"}</td>
                <td>
                  {f.killed ? (
                    <span className="badge bad">killed</span>
                  ) : on === undefined ? (
                    "—"
                  ) : (
                    <span className={`badge ${on ? "ok" : "grey"}`}>{on ? "on" : "off"}</span>
                  )}
                </td>
                <td className="small">
                  {ovs.map((o) => (
                    <div key={o.id}>
                      {o.scope.toLowerCase()}: {o.enabled ? "on" : "off"}{" "}
                      <span className="muted">({o.reason})</span>
                    </div>
                  ))}
                </td>
                <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                  <button className="btn sm" onClick={() => override(f.key, true)}>
                    On
                  </button>{" "}
                  <button className="btn sm" onClick={() => override(f.key, false)}>
                    Off
                  </button>{" "}
                  {platform && (
                    <button
                      className={`btn sm ${f.killed ? "" : "danger"}`}
                      onClick={() => kill(f.key, !f.killed)}
                    >
                      {f.killed ? "Restore" : "Kill"}
                    </button>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Orgs() {
  const { data, reload } = useApi<Org[]>("/admin/organizations");
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({
    name: "",
    taxId: "",
    planTier: "PROFESSIONAL",
    facilityName: "",
    facilityType: "CLINIC",
    state: "",
    adminEmail: "",
    adminName: "",
  });
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ admin: { email: string }; adminTemporaryPassword: string } | null>(
    null,
  );
  return (
    <div className="card flush">
      <div className="card-head">
        <h2>Organizations</h2>
        <button className="btn primary sm" onClick={() => setOpen(true)}>
          Onboard organization
        </button>
      </div>
      <table>
        <thead>
          <tr>
            <th>Name</th>
            <th>Plan</th>
            <th>BAA</th>
            <th>Facilities</th>
          </tr>
        </thead>
        <tbody>
          {data?.map((o) => (
            <tr key={o.id}>
              <td>
                <b>{o.name}</b>
              </td>
              <td>{o.planTier.toLowerCase()}</td>
              <td>
                {o.baaOnFile ? (
                  <span className="badge ok">on file</span>
                ) : (
                  <span className="badge bad">missing</span>
                )}
              </td>
              <td className="small">{o.facilities.map((x) => `${x.name} (${x.state})`).join(", ")}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {open && (
        <Modal
          title="Onboard organization"
          onClose={() => {
            setOpen(false);
            setCreated(null);
            void reload();
          }}
        >
          <ErrorNote error={error} />
          {created ? (
            <div>
              <div className="alert ok">
                Organization created. Give the admin their temporary password securely; they set up MFA at
                first sign-in. Sign a BAA before real patient data is entered.
              </div>
              <dl className="kv">
                <dt>Admin</dt>
                <dd>{created.admin.email}</dd>
                <dt>Temporary password</dt>
                <dd className="mono">{created.adminTemporaryPassword}</dd>
              </dl>
            </div>
          ) : (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                try {
                  setCreated(
                    await api("POST", "/admin/platform/organizations", {
                      name: f.name,
                      taxId: f.taxId,
                      planTier: f.planTier,
                      facility: { name: f.facilityName, type: f.facilityType, state: f.state },
                      admin: { email: f.adminEmail, displayName: f.adminName },
                    }),
                  );
                } catch (err) {
                  setError(errMsg(err));
                }
              }}
            >
              <div className="grid two" style={{ gap: 10 }}>
                <div className="field">
                  <label>Organization name</label>
                  <input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required />
                </div>
                <div className="field">
                  <label>EIN</label>
                  <input
                    placeholder="12-3456789"
                    value={f.taxId}
                    onChange={(e) => setF({ ...f, taxId: e.target.value })}
                    required
                  />
                </div>
                <div className="field">
                  <label>First facility</label>
                  <input
                    value={f.facilityName}
                    onChange={(e) => setF({ ...f, facilityName: e.target.value })}
                    required
                  />
                </div>
                <div className="field">
                  <label>Type</label>
                  <select
                    value={f.facilityType}
                    onChange={(e) => setF({ ...f, facilityType: e.target.value })}
                  >
                    {["CLINIC", "HOSPITAL", "URGENT_CARE", "VIRTUAL_CLINIC", "LAB"].map((t) => (
                      <option key={t} value={t}>
                        {t.replace("_", " ").toLowerCase()}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label>State</label>
                  <input
                    maxLength={2}
                    value={f.state}
                    onChange={(e) => setF({ ...f, state: e.target.value.toUpperCase() })}
                    required
                  />
                </div>
                <div className="field">
                  <label>Plan</label>
                  <select value={f.planTier} onChange={(e) => setF({ ...f, planTier: e.target.value })}>
                    <option>ESSENTIALS</option>
                    <option>PROFESSIONAL</option>
                    <option>ENTERPRISE</option>
                  </select>
                </div>
                <div className="field">
                  <label>Admin name</label>
                  <input
                    value={f.adminName}
                    onChange={(e) => setF({ ...f, adminName: e.target.value })}
                    required
                  />
                </div>
                <div className="field">
                  <label>Admin email</label>
                  <input
                    type="email"
                    value={f.adminEmail}
                    onChange={(e) => setF({ ...f, adminEmail: e.target.value })}
                    required
                  />
                </div>
              </div>
              <button className="btn primary">Create</button>
            </form>
          )}
        </Modal>
      )}
    </div>
  );
}

function Admin() {
  const { roles } = useShell();
  const platform = roles.includes("SUPER_ADMIN");
  return (
    <>
      <div className="page-head">
        <div>
          <h1>{platform ? "Super Admin" : "Administration"}</h1>
          <p className="muted">Every change here is written to the audit trail with your reason.</p>
        </div>
      </div>
      <div className="stack">
        {platform ? <Orgs /> : <Users />}
        <Flags platform={platform} />
      </div>
    </>
  );
}

export default function Page() {
  return (
    <Shell active="admin">
      <Admin />
    </Shell>
  );
}
