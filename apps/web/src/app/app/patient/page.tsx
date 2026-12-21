"use client";

import { useEffect, useState } from "react";
import { VISIT_TYPES } from "@caregrid/shared/clinical-note";
import { Shell, useShell, ErrorNote, Modal } from "@/components/Shell";
import { api, ApiError, fmtDate, fmtDateTime, has, CLINICIAN, MODE_LABEL } from "@/lib/api";
import { errMsg, queryParam } from "@/lib/hooks";
import { age, AllergyChips } from "@/components/Clinical";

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
  sections: { cc?: string } | null;
  addenda: Array<{ id: string; text: string; createdAt: string }>;
}
interface Allergy {
  id: string;
  substance: string;
  reaction: string | null;
  severity: string;
  status: string;
}
interface Medication {
  id: string;
  name: string;
  dose: string | null;
  route: string | null;
  frequency: string | null;
  status: string;
  startedOn: string | null;
}
interface Patient {
  id: string;
  mrn: string;
  givenName: string;
  middleName?: string | null;
  familyName: string;
  preferredName?: string | null;
  birthDate: string;
  sex: string | null;
  genderIdentity?: string | null;
  maritalStatus?: string | null;
  race?: string | null;
  ethnicity?: string | null;
  state: string | null;
  preferredLanguage: string;
  phone?: string | null;
  email?: string | null;
  addressLine1?: string | null;
  addressLine2?: string | null;
  city?: string | null;
  postalCode?: string | null;
  emergencyName?: string | null;
  emergencyRelation?: string | null;
  emergencyPhone?: string | null;
  pharmacy?: string | null;
  insurancePayer?: string | null;
  insuranceMemberId?: string | null;
  insuranceGroup?: string | null;
  insuranceSubscriber?: string | null;
  labels: string[];
}
interface Chart {
  patient: Patient;
  conditions: Array<{
    id: string;
    icd10: string;
    display: string;
    clinicalStatus: string;
    createdAt: string;
  }>;
  observations: Array<{
    id: string;
    loinc: string;
    display: string;
    valueNumber: number | null;
    valueText: string | null;
    unit: string | null;
    effectiveAt: string;
  }>;
  encounters: Array<{
    id: string;
    mode: string;
    visitType?: string;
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
  allergies: Allergy[];
  medications: Medication[];
}
type Banner = Pick<Patient, "id" | "mrn" | "givenName" | "familyName" | "birthDate" | "labels">;

const VISIT_LABEL: Record<string, string> = Object.fromEntries(VISIT_TYPES.map((v) => [v.key, v.label]));
const UNIT: Record<string, string> = {
  "mm[Hg]": "mmHg",
  "[degF]": "°F",
  "[in_i]": "in",
  "[lb_av]": "lb",
  "{score}": "/10",
};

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

function StartVisit({ id, onClose }: { id: string; onClose: () => void }) {
  const [mode, setMode] = useState("IN_PERSON");
  const [visitType, setVisitType] = useState("FOLLOW_UP");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Modal title="Start a visit" onClose={onClose}>
      <ErrorNote error={error} />
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            const r = await api<{ id: string; telehealth?: { token: string } | null }>(
              "POST",
              "/encounters",
              {
                patientId: id,
                mode,
                visitType:
                  mode === "IN_PERSON" ? visitType : visitType === "FOLLOW_UP" ? "TELEHEALTH" : visitType,
              },
            );
            if (r.telehealth) sessionStorage.setItem(`caregrid.link.${r.id}`, r.telehealth.token);
            window.location.href = `/app/encounter/?id=${r.id}`;
          } catch (err) {
            setError(errMsg(err));
            setBusy(false);
          }
        }}
      >
        <div className="field">
          <label>Visit type</label>
          <select value={visitType} onChange={(e) => setVisitType(e.target.value)}>
            {VISIT_TYPES.map((v) => (
              <option key={v.key} value={v.key}>
                {v.label}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label>How is the patient being seen?</label>
          <select value={mode} onChange={(e) => setMode(e.target.value)}>
            <option value="IN_PERSON">In person (clinic)</option>
            <option value="VIDEO">Video visit</option>
            <option value="AUDIO_ONLY">Audio-only visit</option>
          </select>
        </div>
        {mode !== "IN_PERSON" && (
          <p className="small muted">
            A secure patient link is created; send it to the patient by text or email.
          </p>
        )}
        <button className="btn primary" disabled={busy}>
          {busy ? "Starting…" : "Start visit"}
        </button>
      </form>
    </Modal>
  );
}

function Allergies({ chart, reload, canWrite }: { chart: Chart; reload: () => void; canWrite: boolean }) {
  const [f, setF] = useState({ substance: "", reaction: "", severity: "moderate" });
  const [error, setError] = useState<string | null>(null);
  const pid = chart.patient.id;
  return (
    <div className="card">
      <h2>Allergies</h2>
      <ErrorNote error={error} />
      {chart.allergies.length === 0 ? (
        <p className="muted">Not recorded yet.</p>
      ) : (
        <table>
          <tbody>
            {chart.allergies.map((a) => (
              <tr key={a.id} style={a.status !== "active" ? { opacity: 0.5 } : undefined}>
                <td>
                  <b>{a.substance}</b>
                </td>
                <td>{a.reaction ?? "—"}</td>
                <td>
                  <span className={`badge ${a.severity === "severe" ? "bad" : "grey"}`}>{a.severity}</span>
                </td>
                <td>
                  {a.status === "active" && canWrite ? (
                    <button
                      className="btn sm ghost"
                      onClick={async () => {
                        try {
                          await api("PATCH", `/patients/${pid}/allergies/${a.id}`, { status: "inactive" });
                          reload();
                        } catch (e) {
                          setError(errMsg(e));
                        }
                      }}
                    >
                      Inactivate
                    </button>
                  ) : (
                    <span className="small muted">{a.status}</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {canWrite && (
        <form
          className="row inline-form"
          style={{ marginTop: 8 }}
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              await api("POST", `/patients/${pid}/allergies`, f);
              setF({ substance: "", reaction: "", severity: "moderate" });
              reload();
            } catch (err) {
              setError(errMsg(err));
            }
          }}
        >
          <input
            placeholder="Substance"
            value={f.substance}
            onChange={(e) => setF({ ...f, substance: e.target.value })}
            required
          />
          <input
            placeholder="Reaction"
            value={f.reaction}
            onChange={(e) => setF({ ...f, reaction: e.target.value })}
          />
          <select
            value={f.severity}
            onChange={(e) => setF({ ...f, severity: e.target.value })}
            style={{ width: 110 }}
          >
            <option value="mild">Mild</option>
            <option value="moderate">Moderate</option>
            <option value="severe">Severe</option>
          </select>
          <button className="btn">Add</button>
          {!chart.allergies.some((a) => a.status === "active") && (
            <button
              type="button"
              className="btn ghost"
              onClick={async () => {
                try {
                  await api("POST", `/patients/${pid}/allergies`, {
                    substance: "No known drug allergies",
                    severity: "mild",
                  });
                  reload();
                } catch (err) {
                  setError(errMsg(err));
                }
              }}
            >
              Mark NKDA
            </button>
          )}
        </form>
      )}
    </div>
  );
}

function Medications({ chart, reload, canWrite }: { chart: Chart; reload: () => void; canWrite: boolean }) {
  const [f, setF] = useState({ name: "", dose: "", route: "oral", frequency: "" });
  const [error, setError] = useState<string | null>(null);
  const pid = chart.patient.id;
  const active = chart.medications.filter((m) => m.status === "active");
  return (
    <div className="card">
      <h2>Active medications</h2>
      <ErrorNote error={error} />
      {active.length === 0 ? (
        <p className="muted">No active medications recorded.</p>
      ) : (
        <table>
          <tbody>
            {active.map((m) => (
              <tr key={m.id}>
                <td>
                  <b>{m.name}</b> {m.dose}
                </td>
                <td>{[m.route, m.frequency].filter(Boolean).join(", ") || "—"}</td>
                <td>
                  {canWrite && (
                    <button
                      className="btn sm ghost"
                      onClick={async () => {
                        try {
                          await api("PATCH", `/patients/${pid}/medications/${m.id}`, { status: "inactive" });
                          reload();
                        } catch (e) {
                          setError(errMsg(e));
                        }
                      }}
                    >
                      Discontinue
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {canWrite && (
        <form
          className="row inline-form"
          style={{ marginTop: 8 }}
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              await api("POST", `/patients/${pid}/medications`, f);
              setF({ name: "", dose: "", route: "oral", frequency: "" });
              reload();
            } catch (err) {
              setError(errMsg(err));
            }
          }}
        >
          <input
            placeholder="Medication"
            value={f.name}
            onChange={(e) => setF({ ...f, name: e.target.value })}
            required
          />
          <input
            placeholder="Dose, e.g. 10 mg"
            value={f.dose}
            onChange={(e) => setF({ ...f, dose: e.target.value })}
          />
          <select
            value={f.route}
            onChange={(e) => setF({ ...f, route: e.target.value })}
            style={{ width: 110 }}
          >
            {[
              "oral",
              "topical",
              "inhaled",
              "subcutaneous",
              "intramuscular",
              "ophthalmic",
              "nasal",
              "other",
            ].map((r) => (
              <option key={r}>{r}</option>
            ))}
          </select>
          <input
            placeholder="Frequency, e.g. once daily"
            value={f.frequency}
            onChange={(e) => setF({ ...f, frequency: e.target.value })}
          />
          <button className="btn">Add</button>
        </form>
      )}
    </div>
  );
}

function LatestVitals({ chart }: { chart: Chart }) {
  const latest = new Map<string, Chart["observations"][number]>();
  for (const o of chart.observations) if (!latest.has(o.loinc)) latest.set(o.loinc, o);
  const rows = [...latest.values()];
  return (
    <div className="card">
      <h2>Latest vitals</h2>
      {rows.length === 0 ? (
        <p className="muted">None recorded.</p>
      ) : (
        <div className="vitals-grid">
          {rows.map((o) => (
            <div key={o.id} className="vital-tile">
              <div className="l">{o.display}</div>
              <div className="v">
                {o.valueNumber ?? o.valueText}{" "}
                <span className="small muted">{UNIT[o.unit ?? ""] ?? o.unit}</span>
              </div>
              <div className="l">{fmtDate(o.effectiveAt)}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function Visits({ chart }: { chart: Chart }) {
  return (
    <div className="card flush">
      {chart.encounters.length === 0 ? (
        <div className="empty">No visits yet.</div>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Date</th>
              <th>Visit</th>
              <th>Chief complaint / assessment</th>
              <th>Note</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {chart.encounters.map((e) => {
              const n = e.notes[0];
              return (
                <tr key={e.id}>
                  <td>{fmtDateTime(e.startedAt)}</td>
                  <td>
                    {VISIT_LABEL[e.visitType ?? ""] ?? "Visit"}
                    <div className="small muted">{MODE_LABEL[e.mode]}</div>
                  </td>
                  <td style={{ maxWidth: 380 }}>
                    {n?.sections?.cc && <b>{n.sections.cc}</b>}
                    {n?.assessment && (
                      <div className="small muted" style={{ whiteSpace: "pre-wrap" }}>
                        {n.assessment.slice(0, 160)}
                        {n.assessment.length > 160 ? "…" : ""}
                      </div>
                    )}
                  </td>
                  <td>
                    {n ? (
                      <span className={`badge ${n.status === "SIGNED" ? "ok" : "warn"}`}>
                        {n.status === "SIGNED" ? `Signed ${n.signedAt ? fmtDate(n.signedAt) : ""}` : "Draft"}
                      </span>
                    ) : (
                      "—"
                    )}
                    {n && n.addenda.length > 0 && (
                      <span className="badge grey">+{n.addenda.length} addenda</span>
                    )}
                  </td>
                  <td>
                    <div className="row">
                      <a className="btn sm" href={`/app/encounter/?id=${e.id}`}>
                        Open
                      </a>
                      {n?.status === "SIGNED" && (
                        <a className="btn sm ghost" href={`/app/summary/?id=${e.id}`}>
                          Summary
                        </a>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}

function Demographics({ p, canEdit }: { p: Patient; canEdit: boolean }) {
  const kv = (label: string, v: string | null | undefined) => (
    <>
      <dt>{label}</dt>
      <dd>{v || <span className="muted">—</span>}</dd>
    </>
  );
  const address = [p.addressLine1, p.addressLine2, [p.city, p.state, p.postalCode].filter(Boolean).join(" ")]
    .filter(Boolean)
    .join(", ");
  return (
    <div className="grid two">
      <div className="card">
        <div className="row between">
          <h2 style={{ margin: 0 }}>Demographics</h2>
          {canEdit && (
            <a className="btn sm" href={`/app/register/?id=${p.id}`}>
              Edit
            </a>
          )}
        </div>
        <dl className="kv" style={{ marginTop: 12 }}>
          {kv("Legal name", [p.givenName, p.middleName, p.familyName].filter(Boolean).join(" "))}
          {kv("Preferred name", p.preferredName)}
          {kv("Date of birth", `${fmtDate(p.birthDate)} (${age(p.birthDate)} years)`)}
          {kv("Sex", p.sex)}
          {kv("Gender identity", p.genderIdentity)}
          {kv("Marital status", p.maritalStatus)}
          {kv("Race", p.race)}
          {kv("Ethnicity", p.ethnicity)}
          {kv("Language", p.preferredLanguage)}
        </dl>
      </div>
      <div className="stack">
        <div className="card">
          <h2>Contact</h2>
          <dl className="kv">
            {kv("Phone", p.phone)}
            {kv("Email", p.email)}
            {kv("Address", address)}
            {kv(
              "Emergency contact",
              [p.emergencyName, p.emergencyRelation && `(${p.emergencyRelation})`, p.emergencyPhone]
                .filter(Boolean)
                .join(" "),
            )}
            {kv("Pharmacy", p.pharmacy)}
          </dl>
        </div>
        <div className="card">
          <h2>Insurance</h2>
          {"insurancePayer" in p ? (
            <dl className="kv">
              {kv("Payer / plan", p.insurancePayer)}
              {kv("Member ID", p.insuranceMemberId)}
              {kv("Group", p.insuranceGroup)}
              {kv("Subscriber", p.insuranceSubscriber)}
            </dl>
          ) : (
            <p className="muted small">Your role does not include insurance details.</p>
          )}
        </div>
      </div>
    </div>
  );
}

function PatientChart() {
  const { roles } = useShell();
  const id = queryParam("id") ?? "";
  const [chart, setChart] = useState<Chart | null>(null);
  const [banner, setBanner] = useState<Banner | null>(null);
  const [profile, setProfile] = useState<Patient | null>(null);
  const [denied, setDenied] = useState<{ message: string; canBreakGlass: boolean } | null>(null);
  const [bg, setBg] = useState(false);
  const [start, setStart] = useState(false);
  const [tab, setTab] = useState<"summary" | "visits" | "demographics">("summary");
  const [error, setError] = useState<string | null>(null);

  async function load() {
    try {
      setBanner(await api<Banner>("GET", `/patients/${id}`));
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 403)) setError(errMsg(e));
    }
    try {
      setChart(await api<Chart>("GET", `/patients/${id}/chart`));
      setDenied(null);
    } catch (e) {
      if (e instanceof ApiError && e.status === 403) {
        setDenied({
          message:
            e.code === "MISSING_PERMISSION"
              ? "Your role does not include clinical records (minimum necessary)."
              : "You are not on this patient's care team.",
          canBreakGlass: Boolean(e.body.canBreakGlass),
        });
        // Front desk and billing still see registration details.
        try {
          setProfile(await api<Patient>("GET", `/patients/${id}/profile`));
          setTab("demographics");
        } catch {
          /* no demographics access either */
        }
      } else setError(errMsg(e));
    }
  }
  useEffect(() => {
    void load();
  }, []);

  const p = chart?.patient ?? profile ?? banner;
  const full = chart?.patient ?? profile;
  const clinician = has(roles, ...CLINICIAN);
  const canEditDemo = has(roles, "FRONT_DESK", "PHYSICIAN", "NURSE_PRACTITIONER", "PHYSICIAN_ASSISTANT");
  const openVisit = chart?.encounters.find((e) => e.status === "OPEN");
  return (
    <>
      <ErrorNote error={error} />
      {p && (
        <div className="patient-banner">
          <div>
            <div className="name">
              {p.familyName}, {p.givenName}
              {full?.preferredName ? ` "${full.preferredName}"` : ""}
            </div>
            <div className="small muted mono">{p.mrn}</div>
          </div>
          <div>
            <div className="small muted">DOB</div>
            {fmtDate(p.birthDate)} ({age(p.birthDate)}y{full?.sex ? `, ${full.sex[0]!.toUpperCase()}` : ""})
          </div>
          {full?.phone && (
            <div>
              <div className="small muted">Phone</div>
              {full.phone}
            </div>
          )}
          {full && "insurancePayer" in full && (
            <div>
              <div className="small muted">Insurance</div>
              {full.insurancePayer || <span className="muted">Self-pay / none</span>}
            </div>
          )}
          {chart && (
            <div>
              <div className="small muted">Allergies</div>
              <AllergyChips allergies={chart.allergies} />
            </div>
          )}
          {p.labels.map((l) => (
            <span key={l} className="badge warn">
              {l.replaceAll("_", " ").toLowerCase()}
            </span>
          ))}
          <div style={{ flex: 1 }} />
          {chart && clinician && (
            <div className="row">
              {openVisit && (
                <a className="btn" href={`/app/encounter/?id=${openVisit.id}`}>
                  Resume open visit
                </a>
              )}
              <button className="btn primary" onClick={() => setStart(true)}>
                Start visit
              </button>
            </div>
          )}
        </div>
      )}
      {denied && (
        <div className="card" style={{ marginBottom: 16 }}>
          <h2>Clinical record restricted</h2>
          <p className="muted">{denied.message} Your attempt was recorded in the audit trail.</p>
          {denied.canBreakGlass && (
            <button className="btn danger" onClick={() => setBg(true)}>
              Emergency access
            </button>
          )}
        </div>
      )}
      {(chart || profile) && (
        <div className="tabs" style={{ marginBottom: 14 }}>
          {chart && (
            <button className={tab === "summary" ? "on" : ""} onClick={() => setTab("summary")}>
              Summary
            </button>
          )}
          {chart && (
            <button className={tab === "visits" ? "on" : ""} onClick={() => setTab("visits")}>
              Visits ({chart.encounters.length})
            </button>
          )}
          <button className={tab === "demographics" ? "on" : ""} onClick={() => setTab("demographics")}>
            Demographics and insurance
          </button>
        </div>
      )}
      {chart && tab === "summary" && (
        <div className="grid two">
          <div className="stack">
            <Allergies chart={chart} reload={load} canWrite={clinician} />
            <Medications chart={chart} reload={load} canWrite={clinician} />
          </div>
          <div className="stack">
            <div className="card">
              <h2>Problem list</h2>
              {chart.conditions.length === 0 ? (
                <p className="muted">None recorded.</p>
              ) : (
                <table>
                  <tbody>
                    {chart.conditions.map((c) => (
                      <tr key={c.id}>
                        <td className="mono">{c.icd10}</td>
                        <td>{c.display}</td>
                        <td className="small muted">{fmtDate(c.createdAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
            <LatestVitals chart={chart} />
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
        </div>
      )}
      {chart && tab === "visits" && <Visits chart={chart} />}
      {full && tab === "demographics" && <Demographics p={full} canEdit={canEditDemo} />}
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
      {start && <StartVisit id={id} onClose={() => setStart(false)} />}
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
