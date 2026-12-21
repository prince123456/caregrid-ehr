"use client";

import { useState } from "react";
import { Shell, useShell, ErrorNote, Modal } from "@/components/Shell";
import { api, fmtDateTime, has } from "@/lib/api";
import { errMsg, useApi } from "@/lib/hooks";

interface Ev {
  id: string;
  seq: string;
  occurredAt: string;
  action: string;
  outcome: string;
  resourceType: string | null;
  resourceId: string | null;
  userId: string | null;
  patientId: string | null;
  actorRoles: string[];
  flags: string[];
  reason: string | null;
}
interface Alert {
  id: string;
  kind: string;
  severity: string;
  createdAt: string;
  userId: string | null;
  patientId: string | null;
  details: Record<string, unknown>;
}
interface Ecr {
  id: string;
  patientId: string;
  triggerCode: string;
  triggerDisplay: string;
  jurisdiction: string;
  status: string;
  reportability: { timeframe?: string; responsibleAgency?: string } | null;
  createdAt: string;
}

function AuditTrail() {
  const [flagged, setFlagged] = useState(false);
  const { data, error } = useApi<Ev[]>(`/audit/events?limit=100${flagged ? "&flagged=true" : ""}`, [flagged]);
  const { data: chain, reload } = useApi<{
    intact: boolean;
    rowsChecked: string;
    firstBrokenSeq: string | null;
  }>("/audit/verify");
  return (
    <div className="card flush">
      <div className="card-head">
        <h2>Audit trail</h2>
        <div className="row">
          {chain && (
            <span className={`badge ${chain.intact ? "ok" : "bad"}`}>
              {chain.intact
                ? `Hash chain intact · ${chain.rowsChecked} events`
                : `Chain broken at #${chain.firstBrokenSeq}`}
            </span>
          )}
          <button className="btn sm" onClick={reload}>
            Verify chain
          </button>
          <label className="check" style={{ margin: 0 }}>
            <input type="checkbox" checked={flagged} onChange={(e) => setFlagged(e.target.checked)} /> Flagged
            only
          </label>
        </div>
      </div>
      <div style={{ padding: "0 12px" }}>
        <ErrorNote error={error} />
      </div>
      <div style={{ maxHeight: 520, overflowY: "auto" }}>
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>When</th>
              <th>Action</th>
              <th>Resource</th>
              <th>Actor</th>
              <th>Patient</th>
              <th>Flags</th>
            </tr>
          </thead>
          <tbody>
            {data?.map((e) => (
              <tr key={e.id}>
                <td className="mono muted">{e.seq}</td>
                <td className="small">{fmtDateTime(e.occurredAt)}</td>
                <td>
                  <span className={`badge ${e.outcome === "SUCCESS" ? "grey" : "bad"}`}>
                    {e.action.toLowerCase().replace("_", " ")}
                    {e.outcome !== "SUCCESS" ? ` · ${e.outcome.toLowerCase()}` : ""}
                  </span>
                  {e.reason && <div className="small muted">{e.reason.slice(0, 60)}</div>}
                </td>
                <td className="small">{e.resourceType}</td>
                <td className="small">
                  {e.actorRoles.join(", ").toLowerCase().replaceAll("_", " ")}
                  <div className="mono muted">{e.userId?.slice(0, 8)}</div>
                </td>
                <td className="mono small">{e.patientId?.slice(0, 8) ?? ""}</td>
                <td>
                  {e.flags.map((f) => (
                    <span key={f} className="badge warn" style={{ marginRight: 3 }}>
                      {f.toLowerCase().replaceAll("_", " ")}
                    </span>
                  ))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Alerts() {
  const { data, error, reload } = useApi<Alert[]>("/compliance/alerts?open=true");
  const [err, setErr] = useState<string | null>(null);
  return (
    <div className="card flush">
      <div className="card-head">
        <h2>Open alerts</h2>
      </div>
      <div style={{ padding: "0 12px" }}>
        <ErrorNote error={error ?? err} />
      </div>
      {data?.length === 0 && <div className="empty">No open alerts.</div>}
      <table>
        <tbody>
          {data?.map((a) => (
            <tr key={a.id}>
              <td>
                <span
                  className={`badge ${a.severity === "HIGH" || a.severity === "CRITICAL" ? "bad" : "warn"}`}
                >
                  {a.kind.replaceAll("_", " ").toLowerCase()}
                </span>
              </td>
              <td className="small">{fmtDateTime(a.createdAt)}</td>
              <td className="small muted">{String(a.details.reasonCode ?? a.details.category ?? "")}</td>
              <td style={{ textAlign: "right" }}>
                <button
                  className="btn sm"
                  onClick={async () => {
                    try {
                      await api("POST", `/compliance/alerts/${a.id}/acknowledge`);
                      await reload();
                    } catch (e) {
                      setErr(errMsg(e));
                    }
                  }}
                >
                  Acknowledge
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function EcrList() {
  const { data, error } = useApi<Ecr[]>("/ecr");
  const [open, setOpen] = useState<Record<string, unknown> | null>(null);
  return (
    <div className="card flush">
      <div className="card-head">
        <h2>Electronic case reports</h2>
        <span className="small muted">Sandbox public-health router (AIMS in production)</span>
      </div>
      <div style={{ padding: "0 12px" }}>
        <ErrorNote error={error} />
      </div>
      {data?.length === 0 && (
        <div className="empty">
          No reportable conditions yet. Add diagnosis U07.1 or B05.9 in a visit to trigger one.
        </div>
      )}
      <table>
        <tbody>
          {data?.map((r) => (
            <tr key={r.id}>
              <td className="mono">{r.triggerCode}</td>
              <td>{r.triggerDisplay}</td>
              <td>{r.reportability?.responsibleAgency ?? r.jurisdiction}</td>
              <td>
                <span className="badge warn">{r.status.toLowerCase().replace("_", " ")}</span>
                <div className="small muted">{r.reportability?.timeframe}</div>
              </td>
              <td className="small">{fmtDateTime(r.createdAt)}</td>
              <td>
                <button className="btn sm" onClick={async () => setOpen(await api("GET", `/ecr/${r.id}`))}>
                  View eICR
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {open && (
        <Modal title="eICR (FHIR document Bundle)" onClose={() => setOpen(null)}>
          <pre className="mono" style={{ whiteSpace: "pre-wrap", fontSize: 11 }}>
            {JSON.stringify(open.eicr, null, 2)}
          </pre>
        </Modal>
      )}
    </div>
  );
}

function Compliance() {
  const { roles } = useShell();
  const platform = roles.includes("SUPER_ADMIN");
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Audit &amp; eCR</h1>
          <p className="muted">
            Append-only, hash-chained audit log of every access to patient data, including denials and AI use.
          </p>
        </div>
      </div>
      <div className="stack">
        {has(roles, "COMPLIANCE_OFFICER") && (
          <div className="grid two">
            <Alerts />
            <EcrList />
          </div>
        )}
        {!platform && has(roles, "PHYSICIAN") && !has(roles, "COMPLIANCE_OFFICER") && <EcrList />}
        {has(roles, "COMPLIANCE_OFFICER", "SUPER_ADMIN") && <AuditTrail />}
      </div>
    </>
  );
}

export default function Page() {
  return (
    <Shell active="compliance">
      <Compliance />
    </Shell>
  );
}
