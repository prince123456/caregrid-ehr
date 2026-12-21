"use client";

import { useEffect, useState } from "react";
import { Shell, useShell, ErrorNote, Modal } from "@/components/Shell";
import { api, ApiError, fmtDate, fmtDateTime, has, CLINICIAN, MODE_LABEL } from "@/lib/api";
import { errMsg, queryParam } from "@/lib/hooks";

interface Note {
  id: string;
  status: string;
  subjective: string;
  objective: string;
  assessment: string;
  plan: string;
  signedAt: string | null;
  aiModel: string | null;
  editedPercent: number | null;
  addenda: Array<{ id: string; text: string; createdAt: string }>;
}
interface Chart {
  patient: {
    id: string;
    mrn: string;
    givenName: string;
    familyName: string;
    birthDate: string;
    sex: string | null;
    state: string | null;
    preferredLanguage: string;
    labels: string[];
  };
  conditions: Array<{
    id: string;
    icd10: string;
    display: string;
    clinicalStatus: string;
    createdAt: string;
  }>;
  observations: Array<{
    id: string;
    display: string;
    valueNumber: number | null;
    valueText: string | null;
    unit: string | null;
    effectiveAt: string;
  }>;
  encounters: Array<{
    id: string;
    mode: string;
    status: string;
    startedAt: string;
    endedAt: string | null;
    placeOfService: string | null;
    telehealthModifier: string | null;
    notes: Note[];
  }>;
  ecrReports: Array<{
    id: string;
    triggerCode: string;
    triggerDisplay: string;
    jurisdiction: string;
    status: string;
    createdAt: string;
  }>;
}
interface Banner {
  id: string;
  mrn: string;
  givenName: string;
  familyName: string;
  birthDate: string;
  labels: string[];
}

function age(dob: string) {
  const d = new Date(dob);
  const n = new Date();
  return (
    n.getFullYear() - d.getFullYear() - (n < new Date(n.getFullYear(), d.getMonth(), d.getDate()) ? 1 : 0)
  );
}

function BreakGlass({ id, onDone, onClose }: { id: string; onDone: () => void; onClose: () => void }) {
  const [reasonCode, setReason] = useState("MEDICAL_EMERGENCY");
  const [justification, setJ] = useState("");
  const [error, setError] = useState<string | null>(null);
  return (
    <Modal title="Emergency access (break the glass)" onClose={onClose}>
      <div className="alert warn">
        You are not on this patient&apos;s care team. Emergency access lasts 60 minutes, is read-only, and
        immediately alerts the compliance officer.
      </div>
      <ErrorNote error={error} />
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            await api("POST", `/patients/${id}/break-glass`, { reasonCode, justification });
            onDone();
          } catch (err) {
            setError(errMsg(err));
          }
        }}
      >
        <div className="field">
          <label>Reason</label>
          <select value={reasonCode} onChange={(e) => setReason(e.target.value)}>
            {[
              "MEDICAL_EMERGENCY",
              "PATIENT_UNCONSCIOUS",
              "URGENT_CONTINUITY_OF_CARE",
              "PUBLIC_HEALTH_EMERGENCY",
              "OTHER",
            ].map((r) => (
              <option key={r} value={r}>
                {r.replaceAll("_", " ").toLowerCase()}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label>Justification (at least 20 characters)</label>
          <textarea value={justification} onChange={(e) => setJ(e.target.value)} required minLength={20} />
        </div>
        <button className="btn danger">Open record in emergency mode</button>
      </form>
    </Modal>
  );
}

function PatientChart() {
  const { roles } = useShell();
  const id = queryParam("id") ?? "";
  const [chart, setChart] = useState<Chart | null>(null);
  const [banner, setBanner] = useState<Banner | null>(null);
  const [denied, setDenied] = useState<{ message: string; canBreakGlass: boolean } | null>(null);
  const [bg, setBg] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);

  async function load() {
    try {
      setBanner(await api<Banner>("GET", `/patients/${id}`));
    } catch (e) {
      // A 403 here is shown by the restricted-record card below.
      if (!(e instanceof ApiError && e.status === 403)) setError(errMsg(e));
    }
    try {
      setChart(await api<Chart>("GET", `/patients/${id}/chart`));
      setDenied(null);
    } catch (e) {
      if (e instanceof ApiError && e.status === 403)
        setDenied({
          message:
            e.code === "MISSING_PERMISSION"
              ? "Your role does not include clinical records (minimum necessary)."
              : "You are not on this patient's care team.",
          canBreakGlass: Boolean(e.body.canBreakGlass),
        });
      else setError(errMsg(e));
    }
  }
  useEffect(() => {
    void load();
  }, []);

  async function startVisit(mode: string) {
    setStarting(true);
    try {
      const r = await api<{ id: string; telehealth?: { token: string } | null }>("POST", "/encounters", {
        patientId: id,
        mode,
      });
      if (r.telehealth) sessionStorage.setItem(`caregrid.link.${r.id}`, r.telehealth.token);
      window.location.href = `/app/encounter/?id=${r.id}`;
    } catch (e) {
      setError(errMsg(e));
      setStarting(false);
    }
  }

  const p = chart?.patient ?? banner;
  return (
    <>
      <ErrorNote error={error} />
      {p && (
        <div className="patient-banner">
          <div>
            <div className="name">
              {p.familyName}, {p.givenName}
            </div>
            <div className="small muted mono">{p.mrn}</div>
          </div>
          <div>
            <div className="small muted">DOB</div>
            {fmtDate(p.birthDate)} ({age(p.birthDate)}y)
          </div>
          {chart && (
            <div>
              <div className="small muted">Sex</div>
              {chart.patient.sex ?? "—"}
            </div>
          )}
          {chart && (
            <div>
              <div className="small muted">State</div>
              {chart.patient.state ?? "—"}
            </div>
          )}
          {p.labels.map((l) => (
            <span key={l} className="badge warn">
              {l.replaceAll("_", " ").toLowerCase()}
            </span>
          ))}
          <div style={{ flex: 1 }} />
          {chart && has(roles, ...CLINICIAN) && (
            <div className="row">
              <button className="btn" disabled={starting} onClick={() => startVisit("IN_PERSON")}>
                New in-person visit
              </button>
              <button className="btn primary" disabled={starting} onClick={() => startVisit("VIDEO")}>
                New video visit
              </button>
            </div>
          )}
        </div>
      )}
      {denied && (
        <div className="card">
          <h2>Clinical record restricted</h2>
          <p className="muted">{denied.message} Your attempt was recorded in the audit trail.</p>
          {denied.canBreakGlass && (
            <button className="btn danger" onClick={() => setBg(true)}>
              Emergency access
            </button>
          )}
        </div>
      )}
      {chart && (
        <div className="grid two">
          <div className="stack">
            <div className="card">
              <h2>Problems</h2>
              {chart.conditions.length === 0 ? (
                <p className="muted">None recorded.</p>
              ) : (
                <table>
                  <tbody>
                    {chart.conditions.map((c) => (
                      <tr key={c.id}>
                        <td className="mono">{c.icd10}</td>
                        <td>{c.display}</td>
                        <td>
                          <span className="badge ok">{c.clinicalStatus}</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
            <div className="card">
              <h2>Recent vitals</h2>
              {chart.observations.length === 0 ? (
                <p className="muted">None recorded.</p>
              ) : (
                <table>
                  <tbody>
                    {chart.observations.slice(0, 10).map((o) => (
                      <tr key={o.id}>
                        <td>{o.display}</td>
                        <td>
                          <b>{o.valueNumber ?? o.valueText}</b> {o.unit}
                        </td>
                        <td className="small muted">{fmtDateTime(o.effectiveAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
            {chart.ecrReports.length > 0 && (
              <div className="card">
                <h2>Case reports (eCR)</h2>
                <table>
                  <tbody>
                    {chart.ecrReports.map((r) => (
                      <tr key={r.id}>
                        <td className="mono">{r.triggerCode}</td>
                        <td>{r.triggerDisplay}</td>
                        <td>{r.jurisdiction}</td>
                        <td>
                          <span className="badge warn">{r.status.toLowerCase().replace("_", " ")}</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
          <div className="card">
            <h2>Visits and notes</h2>
            {chart.encounters.length === 0 && <p className="muted">No visits yet.</p>}
            <div className="stack">
              {chart.encounters.map((e) => (
                <div key={e.id} style={{ borderBottom: "1px solid var(--line)", paddingBottom: 10 }}>
                  <div className="row between">
                    <div className="row">
                      <b>{fmtDateTime(e.startedAt)}</b>
                      <span className="badge">{MODE_LABEL[e.mode]}</span>
                      <span className={`badge ${e.status === "OPEN" ? "warn" : "ok"}`}>
                        {e.status.replaceAll("_", " ").toLowerCase()}
                      </span>
                      {e.telehealthModifier && (
                        <span className="badge grey">
                          POS {e.placeOfService} · mod {e.telehealthModifier}
                        </span>
                      )}
                    </div>
                    <a className="btn sm" href={`/app/encounter/?id=${e.id}`}>
                      Open
                    </a>
                  </div>
                  {e.notes.map((n) => (
                    <div key={n.id} className="small" style={{ marginTop: 6 }}>
                      <div className="row">
                        <span className={`badge ${n.status === "SIGNED" ? "ok" : "warn"}`}>
                          {n.status === "SIGNED"
                            ? `Signed ${n.signedAt ? fmtDateTime(n.signedAt) : ""}`
                            : "Draft"}
                        </span>
                        {n.aiModel && (
                          <span className="badge grey">
                            AI-assisted{n.editedPercent !== null ? `, ${n.editedPercent}% edited` : ""}
                          </span>
                        )}
                      </div>
                      {n.assessment && (
                        <p style={{ marginTop: 4 }}>
                          <b>A:</b> {n.assessment}
                        </p>
                      )}
                      {n.plan && (
                        <p>
                          <b>P:</b> {n.plan}
                        </p>
                      )}
                      {n.addenda.map((a) => (
                        <p key={a.id} className="muted">
                          <b>Addendum {fmtDateTime(a.createdAt)}:</b> {a.text}
                        </p>
                      ))}
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
      {bg && (
        <BreakGlass
          id={id}
          onClose={() => setBg(false)}
          onDone={() => {
            setBg(false);
            void load();
          }}
        />
      )}
    </>
  );
}

export default function Page() {
  return (
    <Shell active="patients">
      <PatientChart />
    </Shell>
  );
}
