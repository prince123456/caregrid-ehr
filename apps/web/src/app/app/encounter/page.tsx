"use client";

import { useEffect, useMemo, useState } from "react";
import { Shell, useShell, ErrorNote } from "@/components/Shell";
import { ChatPanel, VideoPanel } from "@/components/VideoPanel";
import { api, fmtDate, fmtDateTime, readSession, MODE_LABEL } from "@/lib/api";
import { errMsg, queryParam } from "@/lib/hooks";
import { useVisitRoom } from "@/lib/rtc";

interface Enc {
  id: string;
  mode: "IN_PERSON" | "VIDEO" | "AUDIO_ONLY";
  status: string;
  providerUserId: string;
  startedAt: string;
  endedAt: string | null;
  placeOfService: string | null;
  telehealthModifier: string | null;
  patientLocationState: string | null;
  patient: {
    id: string;
    mrn: string;
    givenName: string;
    familyName: string;
    birthDate: string;
    sex: string | null;
    state: string | null;
    labels: string[];
  };
  notes: Array<{
    id: string;
    status: string;
    authorUserId: string;
    subjective: string;
    objective: string;
    assessment: string;
    plan: string;
    aiModel: string | null;
    aiDraft: unknown;
    signedAt: string | null;
    contentHash: string | null;
    editedPercent: number | null;
    addenda: Array<{ id: string; text: string; createdAt: string }>;
  }>;
  conditions: Array<{ id: string; icd10: string; display: string }>;
  observations: Array<{
    id: string;
    display: string;
    valueNumber: number | null;
    valueText: string | null;
    unit: string | null;
  }>;
  session: {
    id: string;
    status: string;
    audioOnly: boolean;
    patientVerifiedAt: string | null;
    consentAt: string | null;
    transcriptionConsentAt: string | null;
    admittedAt: string | null;
    joinTokenExpiresAt: string;
  } | null;
  appointment: { reason: string | null } | null;
  ecrReports: Array<{
    id: string;
    triggerCode: string;
    triggerDisplay: string;
    jurisdiction: string;
    status: string;
    reportability: { timeframe?: string; responsibleAgency?: string } | null;
  }>;
  aiProvider: "mock" | "anthropic";
}

const VITALS = [
  { loinc: "8480-6", display: "Systolic blood pressure", unit: "mm[Hg]" },
  { loinc: "8462-4", display: "Diastolic blood pressure", unit: "mm[Hg]" },
  { loinc: "8867-4", display: "Heart rate", unit: "/min" },
  { loinc: "8310-5", display: "Body temperature", unit: "Cel" },
  { loinc: "59408-5", display: "Oxygen saturation", unit: "%" },
  { loinc: "29463-7", display: "Body weight", unit: "kg" },
];

function Telehealth({ enc, onChange }: { enc: Enc; onChange: () => void }) {
  const s = readSession();
  const join = useMemo(
    () =>
      enc.session && s
        ? { token: s.token, sessionId: enc.session.id, organizationId: s.ctx?.organizationId }
        : null,
    [enc.session?.id],
  );
  const audioOnly = enc.mode === "AUDIO_ONLY";
  const room = useVisitRoom(enc.status === "OPEN" && enc.session?.status !== "ENDED" ? join : null, {
    audioOnly,
  });
  const [link, setLink] = useState<string | null>(null);
  const [tab, setTab] = useState<"chat" | "transcript">("chat");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const t = sessionStorage.getItem(`caregrid.link.${enc.id}`);
    if (t) setLink(`${window.location.origin}/visit/#${t}`);
  }, [enc.id]);

  async function newLink() {
    try {
      const r = await api<{ token: string }>("POST", `/encounters/${enc.id}/visit-link`);
      sessionStorage.setItem(`caregrid.link.${enc.id}`, r.token);
      setLink(`${window.location.origin}/visit/#${r.token}`);
    } catch (e) {
      setError(errMsg(e));
    }
  }

  const verified = Boolean(enc.session?.patientVerifiedAt);
  return (
    <div className="card">
      <div className="row between" style={{ marginBottom: 10 }}>
        <h2 style={{ margin: 0 }}>{audioOnly ? "Audio visit" : "Video visit"}</h2>
        <div className="row">
          {room.peerPresent && !room.admitted && (
            <button
              className="btn accent"
              onClick={() => {
                room.admit();
                setTimeout(onChange, 500);
              }}
            >
              Admit patient
            </button>
          )}
          {room.phase !== "ended" && enc.status === "OPEN" && (
            <button
              className="btn danger sm"
              onClick={() => {
                room.end();
              }}
            >
              End call
            </button>
          )}
        </div>
      </div>
      <ErrorNote error={error ?? room.error} />
      {enc.status === "OPEN" && room.phase !== "ended" && (
        <div className="field">
          <label>
            Patient link (send by text or email; it expires {fmtDateTime(enc.session!.joinTokenExpiresAt)})
          </label>
          {link ? (
            <div className="copy">
              <input readOnly value={link} onFocus={(e) => e.target.select()} />
              <button className="btn" onClick={() => navigator.clipboard.writeText(link)}>
                Copy
              </button>
              <a className="btn" href={link} target="_blank" rel="noreferrer">
                Open
              </a>
            </div>
          ) : (
            <div className="row">
              <span className="small muted">Links are shown once for security.</span>
              <button className="btn sm" onClick={newLink}>
                Create new link
              </button>
            </div>
          )}
          <div className="small muted" style={{ marginTop: 6 }}>
            Patient:{" "}
            {verified ? (
              <span className="badge ok">identity confirmed · in {enc.patientLocationState}</span>
            ) : (
              <span className="badge grey">not checked in yet</span>
            )}{" "}
            {enc.session?.transcriptionConsentAt ? (
              <span className="badge ok">transcript consent</span>
            ) : verified ? (
              <span className="badge grey">no transcript consent</span>
            ) : null}{" "}
            {room.peerPresent && !room.admitted && <span className="badge warn">in waiting room</span>}
          </div>
        </div>
      )}
      <VideoPanel
        room={room}
        audioOnly={audioOnly}
        peerLabel={`${enc.patient.givenName} ${enc.patient.familyName}`}
        waitingText={
          room.peerPresent
            ? room.admitted
              ? "Connecting…"
              : "Patient is in the waiting room. Admit them to start."
            : "Waiting for the patient to join"
        }
      />
      <div className="tabs" style={{ marginTop: 14 }}>
        <button className={tab === "chat" ? "on" : ""} onClick={() => setTab("chat")}>
          Chat
        </button>
        <button className={tab === "transcript" ? "on" : ""} onClick={() => setTab("transcript")}>
          Live transcript
        </button>
      </div>
      {tab === "chat" ? (
        <ChatPanel room={room} me="clinician" />
      ) : (
        <div className="stack">
          {room.transcriptionConsent || enc.session?.transcriptionConsentAt ? (
            <>
              <div className="row between">
                <span className="small muted">
                  Uses this browser&apos;s speech recognition for your microphone; the patient&apos;s side
                  transcribes theirs.
                </span>
                <button
                  className={`btn sm ${room.listening ? "danger" : ""}`}
                  onClick={room.toggleTranscript}
                >
                  {room.listening ? "Stop transcript" : "Start transcript"}
                </button>
              </div>
              <div className="transcript">
                {room.transcript.length === 0 ? (
                  <span className="muted">Nothing transcribed yet.</span>
                ) : (
                  room.transcript.map((t, i) => (
                    <div key={i}>
                      <b>{t.speaker === "patient" ? "Patient" : "Clinician"}:</b> {t.text}
                    </div>
                  ))
                )}
              </div>
            </>
          ) : (
            <p className="muted small">
              The patient has not consented to transcription. You can still paste or type notes for the AI
              draft.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function NoteEditor({ enc, reload }: { enc: Enc; reload: () => void }) {
  const { me } = useShell();
  const note = enc.notes[0];
  const [f, setF] = useState({
    subjective: note?.subjective ?? "",
    objective: note?.objective ?? "",
    assessment: note?.assessment ?? "",
    plan: note?.plan ?? "",
  });
  const [pasted, setPasted] = useState("");
  const [saved, setSaved] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [attest, setAttest] = useState(false);
  const [addendum, setAddendum] = useState("");
  const [suggest, setSuggest] = useState<Array<{ code: string; display: string }>>([]);
  if (!note) return null;
  const signed = note.status === "SIGNED";
  const mine = note.authorUserId === me.user.id;

  async function save() {
    try {
      await api("PUT", `/encounters/${enc.id}/note`, f);
      setSaved(`Draft saved ${new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`);
    } catch (e) {
      setError(errMsg(e));
    }
  }
  async function aiDraft() {
    setBusy(true);
    setError(null);
    try {
      await api("PUT", `/encounters/${enc.id}/note`, f);
      const r = await api<{
        note: typeof f;
        draft: typeof f & { suggestedIcd10: Array<{ code: string; display: string }> };
      }>("POST", `/encounters/${enc.id}/note/ai-draft`, { transcript: pasted || undefined });
      setF({
        subjective: r.note.subjective,
        objective: r.note.objective,
        assessment: r.note.assessment,
        plan: r.note.plan,
      });
      setSuggest(r.draft.suggestedIcd10);
      setSaved("AI draft added. Review every section before signing.");
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  }
  async function sign() {
    setBusy(true);
    try {
      await api("PUT", `/encounters/${enc.id}/note`, f);
      await api("POST", `/encounters/${enc.id}/note/sign`, { attestation: true });
      reload();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  }
  async function addDx(code: string, display: string) {
    try {
      await api("POST", `/encounters/${enc.id}/conditions`, { icd10: code, display });
      reload();
    } catch (e) {
      setError(errMsg(e));
    }
  }

  return (
    <div className="card soap">
      <div className="row between">
        <h2 style={{ margin: 0 }}>SOAP note</h2>
        {signed ? (
          <span className="badge ok">Signed {note.signedAt && fmtDateTime(note.signedAt)}</span>
        ) : (
          <span className="badge warn">Draft</span>
        )}
      </div>
      <ErrorNote error={error} />
      {!signed && mine && (
        <div style={{ marginTop: 10 }}>
          <div className="ai-note">
            AI draft uses the live transcript and anything you paste below.{" "}
            {enc.aiProvider === "mock"
              ? "This demo uses a built-in drafting engine; no data leaves the server."
              : "Drafts are generated by Claude under a BAA."}{" "}
            You must review and sign; AI output is never final.
          </div>
          <textarea
            placeholder={
              "Optional: paste or type visit notes, e.g.\nPatient: I've had a cough and fever for three days.\nClinician: Let's do a COVID test and rest."
            }
            value={pasted}
            onChange={(e) => setPasted(e.target.value)}
            style={{ minHeight: 60 }}
          />
          <div className="row" style={{ marginTop: 6 }}>
            <button className="btn accent" onClick={aiDraft} disabled={busy}>
              {busy ? "Drafting…" : "✨ AI draft"}
            </button>
            {saved && <span className="small muted">{saved}</span>}
          </div>
          {suggest.length > 0 && (
            <div className="small" style={{ marginTop: 8 }}>
              Suggested diagnoses:{" "}
              {suggest.map((s) => (
                <button
                  key={s.code}
                  className="btn sm"
                  style={{ marginRight: 4 }}
                  onClick={() => addDx(s.code, s.display)}
                >
                  + {s.code} {s.display}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      {(["subjective", "objective", "assessment", "plan"] as const).map((k) => (
        <div key={k}>
          <label htmlFor={k}>{k[0]!.toUpperCase() + k.slice(1)}</label>
          {signed || !mine ? (
            <p style={{ whiteSpace: "pre-wrap" }}>{note[k] || <span className="muted">—</span>}</p>
          ) : (
            <textarea
              id={k}
              value={f[k]}
              onChange={(e) => setF({ ...f, [k]: e.target.value })}
              onBlur={save}
            />
          )}
        </div>
      ))}
      {!signed && mine && (
        <div style={{ marginTop: 12 }}>
          <label className="check">
            <input type="checkbox" checked={attest} onChange={(e) => setAttest(e.target.checked)} /> I
            reviewed this note, including any AI-drafted text, and it accurately reflects the visit.
          </label>
          <div className="row" style={{ marginTop: 8 }}>
            <button className="btn" onClick={save}>
              Save draft
            </button>
            <button className="btn primary" disabled={!attest || busy} onClick={sign}>
              Sign note
            </button>
          </div>
        </div>
      )}
      {signed && (
        <div style={{ marginTop: 10 }}>
          <p className="small muted">
            Locked. Content hash <span className="mono">{note.contentHash?.slice(0, 16)}…</span>
            {note.aiModel && ` · AI-assisted (${note.editedPercent ?? 0}% edited by clinician)`}
          </p>
          {note.addenda.map((a) => (
            <div key={a.id} className="alert info">
              <b>Addendum {fmtDateTime(a.createdAt)}:</b> {a.text}
            </div>
          ))}
          <label>Add an addendum</label>
          <textarea value={addendum} onChange={(e) => setAddendum(e.target.value)} />
          <button
            className="btn sm"
            style={{ marginTop: 6 }}
            disabled={!addendum.trim()}
            onClick={async () => {
              try {
                await api("POST", `/encounters/${enc.id}/note/addenda`, { text: addendum });
                setAddendum("");
                reload();
              } catch (e) {
                setError(errMsg(e));
              }
            }}
          >
            Add addendum
          </button>
        </div>
      )}
    </div>
  );
}

function Clinical({ enc, reload }: { enc: Enc; reload: () => void }) {
  const [v, setV] = useState({ idx: 0, value: "" });
  const [dx, setDx] = useState({ icd10: "", display: "" });
  const [error, setError] = useState<string | null>(null);
  const open = enc.status === "OPEN";
  return (
    <div className="card">
      <h2>Vitals and diagnoses</h2>
      <ErrorNote error={error} />
      <table>
        <tbody>
          {enc.observations.map((o) => (
            <tr key={o.id}>
              <td>{o.display}</td>
              <td>
                <b>{o.valueNumber ?? o.valueText}</b> {o.unit}
              </td>
            </tr>
          ))}
          {enc.observations.length === 0 && (
            <tr>
              <td className="muted">No vitals recorded.</td>
            </tr>
          )}
        </tbody>
      </table>
      {open && (
        <form
          className="row"
          style={{ margin: "8px 0 14px" }}
          onSubmit={async (e) => {
            e.preventDefault();
            const def = VITALS[v.idx]!;
            try {
              await api("POST", `/encounters/${enc.id}/observations`, {
                ...def,
                valueNumber: Number(v.value),
              });
              setV({ ...v, value: "" });
              reload();
            } catch (err) {
              setError(errMsg(err));
            }
          }}
        >
          <select
            value={v.idx}
            onChange={(e) => setV({ ...v, idx: Number(e.target.value) })}
            style={{ flex: 2 }}
          >
            {VITALS.map((x, i) => (
              <option key={x.loinc} value={i}>
                {x.display} ({x.unit})
              </option>
            ))}
          </select>
          <input
            type="number"
            step="any"
            value={v.value}
            onChange={(e) => setV({ ...v, value: e.target.value })}
            placeholder="Value"
            style={{ flex: 1 }}
            required
          />
          <button className="btn">Add</button>
        </form>
      )}
      <table>
        <tbody>
          {enc.conditions.map((c) => (
            <tr key={c.id}>
              <td className="mono">{c.icd10}</td>
              <td>{c.display}</td>
            </tr>
          ))}
          {enc.conditions.length === 0 && (
            <tr>
              <td className="muted">No diagnoses yet.</td>
            </tr>
          )}
        </tbody>
      </table>
      {open && (
        <form
          className="row"
          style={{ marginTop: 8 }}
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              await api("POST", `/encounters/${enc.id}/conditions`, dx);
              setDx({ icd10: "", display: "" });
              reload();
            } catch (err) {
              setError(errMsg(err));
            }
          }}
        >
          <input
            placeholder="ICD-10 e.g. J02.9"
            value={dx.icd10}
            onChange={(e) => setDx({ ...dx, icd10: e.target.value })}
            style={{ flex: 1 }}
            required
          />
          <input
            placeholder="Description"
            value={dx.display}
            onChange={(e) => setDx({ ...dx, display: e.target.value })}
            style={{ flex: 2 }}
            required
          />
          <button className="btn">Add</button>
        </form>
      )}
      {enc.ecrReports.map((r) => (
        <div key={r.id} className="alert warn" style={{ marginTop: 10 }}>
          <b>Reportable condition: eCR sent.</b> {r.triggerDisplay} ({r.triggerCode}) →{" "}
          {r.reportability?.responsibleAgency ?? r.jurisdiction}. Status:{" "}
          {r.status.toLowerCase().replace("_", " ")}
          {r.reportability?.timeframe ? `, report ${r.reportability.timeframe.toLowerCase()}` : ""}.
        </div>
      ))}
    </div>
  );
}

function Encounter() {
  const id = queryParam("id") ?? "";
  const [enc, setEnc] = useState<Enc | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [home, setHome] = useState(true);
  async function load() {
    try {
      setEnc(await api<Enc>("GET", `/encounters/${id}`));
    } catch (e) {
      setError(errMsg(e));
    }
  }
  useEffect(() => {
    void load();
  }, []);
  if (error) return <ErrorNote error={error} />;
  if (!enc) return <div className="empty">Loading visit…</div>;
  const p = enc.patient;
  return (
    <>
      <div className="patient-banner">
        <div>
          <div className="name">
            <a href={`/app/patient/?id=${p.id}`}>
              {p.familyName}, {p.givenName}
            </a>
          </div>
          <div className="small muted mono">{p.mrn}</div>
        </div>
        <div>
          <div className="small muted">DOB</div>
          {fmtDate(p.birthDate)}
        </div>
        <div>
          <div className="small muted">Visit</div>
          {MODE_LABEL[enc.mode]} · {fmtDateTime(enc.startedAt)}
        </div>
        {enc.appointment?.reason && (
          <div>
            <div className="small muted">Reason</div>
            {enc.appointment.reason}
          </div>
        )}
        <span className={`badge ${enc.status === "OPEN" ? "warn" : "ok"}`}>
          {enc.status.replaceAll("_", " ").toLowerCase()}
        </span>
        {enc.telehealthModifier && (
          <span className="badge grey">
            POS {enc.placeOfService} · modifier {enc.telehealthModifier}
          </span>
        )}
        <div style={{ flex: 1 }} />
        {enc.status === "OPEN" && !enc.endedAt && (
          <div className="row">
            {enc.mode !== "IN_PERSON" && (
              <label className="check" style={{ margin: 0 }}>
                <input type="checkbox" checked={home} onChange={(e) => setHome(e.target.checked)} /> Patient
                at home
              </label>
            )}
            <button
              className="btn primary"
              onClick={async () => {
                try {
                  await api("POST", `/encounters/${enc.id}/end`, { patientAtHome: home });
                  await load();
                } catch (e) {
                  setError(errMsg(e));
                }
              }}
            >
              Finish visit
            </button>
          </div>
        )}
      </div>
      <div className="grid visit">
        <div className="stack">
          {enc.mode !== "IN_PERSON" && enc.session && <Telehealth enc={enc} onChange={load} />}
          <Clinical enc={enc} reload={load} />
        </div>
        <NoteEditor key={enc.notes[0]?.status} enc={enc} reload={load} />
      </div>
    </>
  );
}

export default function Page() {
  return (
    <Shell active="schedule">
      <Encounter />
    </Shell>
  );
}
