"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  EXAM_SYSTEMS,
  HPI_ELEMENTS,
  NoteSectionsSchema,
  ROS_SYSTEMS,
  VISIT_TEMPLATES,
  VISIT_TYPES,
  VITAL_SIGNS,
  bmi,
  emptySections,
  missingForSignature,
  renderSoap,
  vitalLines,
  type NoteSections,
  type VitalKey,
} from "@caregrid/shared/clinical-note";
import { Shell, useShell, ErrorNote } from "@/components/Shell";
import { ChatPanel, VideoPanel } from "@/components/VideoPanel";
import { AllergyChips, age, type AllergyRow } from "@/components/Clinical";
import {
  Assessment,
  ChiefComplaint,
  Exam,
  History,
  Hpi,
  Plan,
  Ros,
  Section,
  type Update,
} from "@/components/NoteSections";
import { api, fmtDate, fmtDateTime, readSession, MODE_LABEL } from "@/lib/api";
import { errMsg, queryParam } from "@/lib/hooks";
import { useVisitRoom } from "@/lib/rtc";

interface MedRow {
  id: string;
  name: string;
  dose: string | null;
  route: string | null;
  frequency: string | null;
  status: string;
}
interface Enc {
  id: string;
  mode: "IN_PERSON" | "VIDEO" | "AUDIO_ONLY";
  visitType: string;
  status: string;
  providerUserId: string;
  startedAt: string;
  endedAt: string | null;
  roomedAt: string | null;
  placeOfService: string | null;
  telehealthModifier: string | null;
  patientLocationState: string | null;
  patient: {
    id: string;
    mrn: string;
    givenName: string;
    familyName: string;
    preferredName: string | null;
    birthDate: string;
    sex: string | null;
    state: string | null;
    phone: string | null;
    insurancePayer?: string | null;
    pharmacy: string | null;
    preferredLanguage: string;
    labels: string[];
    allergies: AllergyRow[];
    medications: MedRow[];
    conditions: Array<{ id: string; icd10: string; display: string; encounterId: string | null }>;
  };
  notes: Array<{
    id: string;
    status: string;
    authorUserId: string;
    subjective: string;
    objective: string;
    assessment: string;
    plan: string;
    sections: unknown;
    template: string | null;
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
    loinc: string;
    display: string;
    valueNumber: number | null;
    valueText: string | null;
    unit: string | null;
    effectiveAt: string;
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

/** Latest value of each vital sign, keyed by our vital key. */
function latestVitals(enc: Enc): Partial<Record<VitalKey, number>> {
  const byLoinc = new Map<string, VitalKey>(VITAL_SIGNS.map((v) => [v.loinc, v.key]));
  const out: Partial<Record<VitalKey, number>> = {};
  for (const o of enc.observations) {
    const k = byLoinc.get(o.loinc);
    if (k && o.valueNumber !== null) out[k] = o.valueNumber;
  }
  return out;
}

function vitalFlag(k: VitalKey, v: number): boolean {
  switch (k) {
    case "systolic":
      return v >= 140 || v < 90;
    case "diastolic":
      return v >= 90 || v < 60;
    case "heartRate":
      return v > 100 || v < 50;
    case "respRate":
      return v > 20 || v < 10;
    case "temperature":
      return v >= 100.4 || v < 95;
    case "spo2":
      return v < 94;
    case "pain":
      return v >= 7;
    default:
      return false;
  }
}

/** Legacy free-text notes (Release 1) open as structured notes with their text carried over. */
function initialSections(
  note: Enc["notes"][number] | undefined,
  reason: string | null | undefined,
): NoteSections {
  if (note?.sections) return NoteSectionsSchema.parse(note.sections);
  const s = emptySections();
  if (!note) return s;
  s.cc = reason ?? "";
  s.hpi.narrative = note.subjective;
  s.examNotes = note.objective;
  s.assessment = note.assessment;
  s.plan.narrative = note.plan;
  return s;
}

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

const UNIT_LABEL: Record<string, string> = {
  systolic: "mmHg",
  diastolic: "mmHg",
  heartRate: "bpm",
  respRate: "/min",
  temperature: "°F",
  spo2: "%",
  height: "in",
  weight: "lb",
  pain: "/10",
};

function Vitals({ enc, reload, ro }: { enc: Enc; reload: () => void; ro: boolean }) {
  const latest = latestVitals(enc);
  const [f, setF] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const h = Number(f.height || latest.height || 0);
  const w = Number(f.weight || latest.weight || 0);
  const liveBmi = bmi(h, w);
  const last = enc.observations.at(-1);
  return (
    <Section id="vitals" title="Vitals">
      <ErrorNote error={error} />
      {Object.keys(latest).length > 0 ? (
        <div className="vitals-grid" style={{ marginBottom: 10 }}>
          {latest.systolic !== undefined && latest.diastolic !== undefined && (
            <div
              className={`vital-tile ${vitalFlag("systolic", latest.systolic) || vitalFlag("diastolic", latest.diastolic) ? "flag" : ""}`}
            >
              <div className="l">Blood pressure</div>
              <div className="v">
                {latest.systolic}/{latest.diastolic}
              </div>
              <div className="l">mmHg</div>
            </div>
          )}
          {VITAL_SIGNS.filter(
            (v) => v.key !== "systolic" && v.key !== "diastolic" && latest[v.key] !== undefined,
          ).map((v) => (
            <div key={v.key} className={`vital-tile ${vitalFlag(v.key, latest[v.key]!) ? "flag" : ""}`}>
              <div className="l">{v.label}</div>
              <div className="v">{latest[v.key]}</div>
              <div className="l">{UNIT_LABEL[v.key]}</div>
            </div>
          ))}
          {bmi(latest.height, latest.weight) && (
            <div className="vital-tile">
              <div className="l">BMI</div>
              <div className="v">{bmi(latest.height, latest.weight)}</div>
              <div className="l">kg/m²</div>
            </div>
          )}
        </div>
      ) : (
        <p className="small muted" style={{ marginTop: 0 }}>
          No vitals yet.{" "}
          {enc.mode !== "IN_PERSON" && "For telehealth, record patient-reported values if available."}
        </p>
      )}
      {last && <p className="small muted">Last recorded {fmtDateTime(last.effectiveAt)}</p>}
      {!ro && (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            const body: Record<string, number> = {};
            for (const v of VITAL_SIGNS) if (f[v.key]?.trim()) body[v.key] = Number(f[v.key]);
            if (Object.keys(body).length === 0) return setError("Enter at least one vital sign.");
            setBusy(true);
            try {
              await api("POST", `/encounters/${enc.id}/vitals`, body);
              setF({});
              setError(null);
              reload();
            } catch (err) {
              setError(errMsg(err));
            } finally {
              setBusy(false);
            }
          }}
        >
          <div className="grid form">
            {VITAL_SIGNS.map((v) => (
              <div className="field" key={v.key}>
                <label htmlFor={`v-${v.key}`}>
                  {v.label} <span className="muted">({UNIT_LABEL[v.key]})</span>
                </label>
                <input
                  id={`v-${v.key}`}
                  type="number"
                  step="any"
                  min={v.min}
                  max={v.max}
                  value={f[v.key] ?? ""}
                  onChange={(e) => setF({ ...f, [v.key]: e.target.value })}
                />
              </div>
            ))}
            <div className="field">
              <label>BMI (calculated)</label>
              <input readOnly value={liveBmi ?? ""} placeholder="Height + weight" />
            </div>
          </div>
          <button className="btn" disabled={busy}>
            {busy ? "Saving…" : "Save vitals"}
          </button>
        </form>
      )}
    </Section>
  );
}

function MedsAllergies({
  enc,
  s,
  update,
  ro,
  reload,
}: {
  enc: Enc;
  s: NoteSections;
  update: Update;
  ro: boolean;
  reload: () => void;
}) {
  const p = enc.patient;
  const [allergy, setAllergy] = useState({ substance: "", reaction: "" });
  const [med, setMed] = useState({ name: "", dose: "", frequency: "" });
  const [error, setError] = useState<string | null>(null);
  const meds = p.medications.filter((m) => m.status === "active");
  const allergies = p.allergies.filter((a) => a.status === "active");
  const call = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      setError(null);
      reload();
    } catch (e) {
      setError(errMsg(e));
    }
  };
  return (
    <Section id="meds" title="Medications and allergies">
      <ErrorNote error={error} />
      <div className="grid two" style={{ gap: 16 }}>
        <div>
          <label>Allergies</label>
          {allergies.length === 0 ? (
            <p className="small muted">None recorded. Ask the patient.</p>
          ) : (
            <ul style={{ margin: "4px 0", paddingLeft: 18 }}>
              {allergies.map((a) => (
                <li key={a.id}>
                  <b>{a.substance}</b>
                  {a.reaction ? `: ${a.reaction}` : ""}{" "}
                  {a.severity === "severe" && <span className="badge bad">severe</span>}
                </li>
              ))}
            </ul>
          )}
          {!ro && (
            <form
              className="row inline-form"
              onSubmit={(e) => {
                e.preventDefault();
                void call(() => api("POST", `/patients/${p.id}/allergies`, allergy)).then(() =>
                  setAllergy({ substance: "", reaction: "" }),
                );
              }}
            >
              <input
                placeholder="Substance"
                value={allergy.substance}
                onChange={(e) => setAllergy({ ...allergy, substance: e.target.value })}
                required
              />
              <input
                placeholder="Reaction"
                value={allergy.reaction}
                onChange={(e) => setAllergy({ ...allergy, reaction: e.target.value })}
              />
              <button className="btn sm">Add</button>
              {allergies.length === 0 && (
                <button
                  type="button"
                  className="btn sm ghost"
                  onClick={() =>
                    void call(() =>
                      api("POST", `/patients/${p.id}/allergies`, {
                        substance: "No known drug allergies",
                        severity: "mild",
                      }),
                    )
                  }
                >
                  NKDA
                </button>
              )}
            </form>
          )}
          <label className="check" style={{ marginTop: 8 }}>
            <input
              type="checkbox"
              disabled={ro}
              checked={s.allergiesReviewed}
              onChange={(e) => update((x) => ({ ...x, allergiesReviewed: e.target.checked }))}
            />{" "}
            Allergies reviewed with patient
          </label>
        </div>
        <div>
          <label>Current medications</label>
          {meds.length === 0 ? (
            <p className="small muted">None recorded.</p>
          ) : (
            <ul style={{ margin: "4px 0", paddingLeft: 18 }}>
              {meds.map((m) => (
                <li key={m.id}>
                  <b>{m.name}</b> {[m.dose, m.route, m.frequency].filter(Boolean).join(", ")}{" "}
                  {!ro && (
                    <button
                      type="button"
                      className="btn sm ghost"
                      onClick={() =>
                        void call(() =>
                          api("PATCH", `/patients/${p.id}/medications/${m.id}`, { status: "inactive" }),
                        )
                      }
                    >
                      Stop
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {!ro && (
            <form
              className="row inline-form"
              onSubmit={(e) => {
                e.preventDefault();
                void call(() => api("POST", `/patients/${p.id}/medications`, med)).then(() =>
                  setMed({ name: "", dose: "", frequency: "" }),
                );
              }}
            >
              <input
                placeholder="Medication"
                value={med.name}
                onChange={(e) => setMed({ ...med, name: e.target.value })}
                required
              />
              <input
                placeholder="Dose"
                value={med.dose}
                onChange={(e) => setMed({ ...med, dose: e.target.value })}
                style={{ width: 90 }}
              />
              <input
                placeholder="How often"
                value={med.frequency}
                onChange={(e) => setMed({ ...med, frequency: e.target.value })}
                style={{ width: 110 }}
              />
              <button className="btn sm">Add</button>
            </form>
          )}
          <label className="check" style={{ marginTop: 8 }}>
            <input
              type="checkbox"
              disabled={ro}
              checked={s.medsReviewed}
              onChange={(e) => update((x) => ({ ...x, medsReviewed: e.target.checked }))}
            />{" "}
            Medications reviewed and reconciled
          </label>
        </div>
      </div>
      {p.pharmacy && <p className="small muted">Preferred pharmacy: {p.pharmacy}</p>}
    </Section>
  );
}

function SignSection({
  enc,
  s,
  flush,
  reload,
  mine,
}: {
  enc: Enc;
  s: NoteSections;
  flush: () => Promise<void>;
  reload: () => void;
  mine: boolean;
}) {
  const note = enc.notes[0]!;
  const signed = note.status === "SIGNED";
  const [attest, setAttest] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [addendum, setAddendum] = useState("");
  const missing = missingForSignature(s);
  const preview = useMemo(() => renderSoap(s, vitalLines(latestVitals(enc))), [s, enc]);
  const text = signed ? note : preview;
  return (
    <Section
      id="sign"
      title={signed ? "Signed note" : "Review and sign"}
      actions={
        signed ? (
          <a className="btn sm" href={`/app/summary/?id=${enc.id}`}>
            Visit summary / print
          </a>
        ) : null
      }
    >
      <ErrorNote error={error} />
      {(["subjective", "objective", "assessment", "plan"] as const).map((k) => (
        <div key={k} style={{ marginBottom: 10 }}>
          <label>{k[0]!.toUpperCase() + k.slice(1)}</label>
          <p style={{ whiteSpace: "pre-wrap", margin: 0 }} className={text[k] ? "" : "muted"}>
            {text[k] || "Nothing documented yet."}
          </p>
        </div>
      ))}
      {!signed && mine && (
        <>
          {missing.length > 0 ? (
            <div className="alert warn">
              Before signing, complete: <b>{missing.join(", ")}</b>.
            </div>
          ) : (
            <div className="alert ok">All required sections are complete.</div>
          )}
          <label className="check">
            <input type="checkbox" checked={attest} onChange={(e) => setAttest(e.target.checked)} /> I
            reviewed this note, including any AI-drafted text, and it accurately reflects the visit.
          </label>
          <button
            className="btn primary"
            style={{ marginTop: 8 }}
            disabled={!attest || busy || missing.length > 0}
            onClick={async () => {
              setBusy(true);
              try {
                await flush();
                await api("POST", `/encounters/${enc.id}/note/sign`, { attestation: true });
                reload();
              } catch (e) {
                setError(errMsg(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? "Signing…" : "Sign note"}
          </button>
        </>
      )}
      {!signed && !mine && (
        <p className="small muted">Only the visit&apos;s author can edit and sign this note.</p>
      )}
      {signed && (
        <>
          <p className="small muted">
            Signed {note.signedAt && fmtDateTime(note.signedAt)}. Locked; content hash{" "}
            <span className="mono">{note.contentHash?.slice(0, 16)}…</span>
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
        </>
      )}
    </Section>
  );
}

function AiScribe({
  enc,
  flush,
  onDraft,
}: {
  enc: Enc;
  flush: () => Promise<void>;
  onDraft: (sections: NoteSections, suggestions: Array<{ code: string; display: string }>) => void;
}) {
  const [pasted, setPasted] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="card">
      <h2>AI scribe</h2>
      <div className="ai-note">
        Fills only empty sections (chief complaint, HPI, exam findings, assessment, plan) from the live
        transcript or what you paste here.{" "}
        {enc.aiProvider === "mock"
          ? "Demo drafting engine; no data leaves the server."
          : "Drafted by Claude under a BAA."}{" "}
        You review and sign; AI output is never final.
      </div>
      <ErrorNote error={error} />
      <textarea
        placeholder={
          "Paste or type visit dialogue, e.g.\nPatient: I've had a sore throat and fever for three days.\nClinician: Let's do a rapid strep test."
        }
        value={pasted}
        onChange={(e) => setPasted(e.target.value)}
        style={{ minHeight: 80 }}
      />
      <div className="row" style={{ marginTop: 6 }}>
        <button
          className="btn accent"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setError(null);
            try {
              await flush();
              const r = await api<{
                note: { sections: unknown };
                draft: { suggestedIcd10: Array<{ code: string; display: string }> };
              }>("POST", `/encounters/${enc.id}/note/ai-draft`, { transcript: pasted || undefined });
              onDraft(NoteSectionsSchema.parse(r.note.sections ?? {}), r.draft.suggestedIcd10 ?? []);
              setMsg("Draft added to empty sections. Review each one.");
            } catch (e) {
              setError(errMsg(e));
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? "Drafting…" : "✨ Draft with AI"}
        </button>
        {msg && <span className="small muted">{msg}</span>}
      </div>
    </div>
  );
}

const NAV: Array<{ id: string; label: string; done: (s: NoteSections, enc: Enc) => boolean }> = [
  { id: "vitals", label: "Vitals", done: (_s, enc) => enc.observations.length > 0 },
  { id: "cc", label: "Chief complaint", done: (s) => Boolean(s.cc.trim()) },
  {
    id: "hpi",
    label: "HPI",
    done: (s) => Boolean(s.hpi.narrative.trim()) || HPI_ELEMENTS.some((e) => s.hpi[e.key].trim()),
  },
  {
    id: "ros",
    label: "Review of systems",
    done: (s) => ROS_SYSTEMS.some((r) => (s.ros[r.key]?.status ?? "nr") !== "nr"),
  },
  {
    id: "history",
    label: "PMH / PSH / FH / SH",
    done: (s) =>
      Boolean(s.pmh.trim() || s.psh.trim() || s.fh.trim() || Object.values(s.sh).some((v) => v.trim())),
  },
  { id: "meds", label: "Meds and allergies", done: (s) => s.medsReviewed && s.allergiesReviewed },
  {
    id: "exam",
    label: "Physical exam",
    done: (s) => EXAM_SYSTEMS.some((e) => (s.exam[e.key]?.status ?? "nr") !== "nr"),
  },
  { id: "assessment", label: "Assessment", done: (s) => Boolean(s.assessment.trim()) },
  {
    id: "plan",
    label: "Plan",
    done: (s) => Boolean(s.plan.narrative.trim() || s.plan.orders.trim() || s.plan.medications.trim()),
  },
  { id: "sign", label: "Sign", done: (_s, enc) => enc.notes[0]?.status === "SIGNED" },
];

function Workspace({ enc, reload }: { enc: Enc; reload: () => void }) {
  const { me } = useShell();
  const note = enc.notes[0];
  const signed = note?.status === "SIGNED";
  const mine = note?.authorUserId === me.user.id;
  const ro = signed || !mine;
  const [s, setS] = useState<NoteSections>(() => initialSections(note, enc.appointment?.reason));
  const [template, setTemplate] = useState<string>(note?.template ?? "");
  const [saveState, setSaveState] = useState<"saved" | "dirty" | "saving" | "error">("saved");
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [suggest, setSuggest] = useState<Array<{ code: string; display: string }>>([]);
  const latest = useRef({ s, template });
  latest.current = { s, template };
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flush = useCallback(async () => {
    if (ro) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setSaveState("saving");
    try {
      await api("PUT", `/encounters/${enc.id}/note`, {
        sections: latest.current.s,
        ...(latest.current.template ? { template: latest.current.template } : {}),
      });
      setSaveState("saved");
      setSavedAt(new Date());
    } catch (e) {
      setSaveState("error");
      setError(errMsg(e));
      throw e;
    }
  }, [enc.id, ro]);

  const update: Update = (fn) => {
    if (ro) return;
    setS((cur) => fn(cur));
    setSaveState("dirty");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush().catch(() => undefined), 1200);
  };

  // Save before leaving the page.
  useEffect(() => {
    const onLeave = (e: BeforeUnloadEvent) => {
      if (timer.current) {
        void flush().catch(() => undefined);
        e.preventDefault();
      }
    };
    window.addEventListener("beforeunload", onLeave);
    return () => window.removeEventListener("beforeunload", onLeave);
  }, [flush]);

  async function addDx(code: string, display: string) {
    try {
      await api("POST", `/encounters/${enc.id}/conditions`, { icd10: code, display });
      setError(null);
      reload();
    } catch (e) {
      setError(errMsg(e));
    }
  }

  if (!note) return <div className="card">This visit has no note.</div>;
  const telehealth = enc.mode !== "IN_PERSON";
  const reloadKeep = async () => {
    await flush().catch(() => undefined);
    reload();
  };
  return (
    <div className={`workspace ${ro && !telehealth ? "no-side" : ""}`}>
      <nav className="section-nav" aria-label="Note sections">
        {NAV.map((n) => {
          const done = n.done(s, enc);
          return (
            <a key={n.id} href={`#${n.id}`}>
              <span>{n.label}</span>
              <span className={done ? "done" : "todo"}>{done ? "✓" : "○"}</span>
            </a>
          );
        })}
        <div className="small muted" style={{ padding: "8px 10px" }}>
          {ro
            ? signed
              ? "Signed and locked"
              : "Read only"
            : saveState === "saving"
              ? "Saving…"
              : saveState === "dirty"
                ? "Unsaved changes"
                : saveState === "error"
                  ? "Save failed"
                  : savedAt
                    ? `Saved ${savedAt.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`
                    : "All changes saved"}
        </div>
      </nav>
      <div className="stack">
        <ErrorNote error={error} />
        {!ro && (
          <div className="card row between" style={{ flexWrap: "wrap", gap: 8 }}>
            <div className="row">
              <label htmlFor="template" style={{ margin: 0 }}>
                Template
              </label>
              <select
                id="template"
                value=""
                onChange={(e) => {
                  const t = VISIT_TEMPLATES.find((x) => x.key === e.target.value);
                  if (!t) return;
                  setTemplate(t.key);
                  update((x) => t.apply(x));
                }}
                style={{ width: 260 }}
              >
                <option value="">
                  {template
                    ? `Applied: ${VISIT_TEMPLATES.find((x) => x.key === template)?.label ?? template}`
                    : "Apply a visit template…"}
                </option>
                {VISIT_TEMPLATES.map((t) => (
                  <option key={t.key} value={t.key}>
                    {t.label}: {t.description}
                  </option>
                ))}
              </select>
            </div>
            <span className="small muted">
              Templates fill blanks only; they never overwrite what you wrote.
            </span>
          </div>
        )}
        <Vitals enc={enc} reload={reloadKeep} ro={signed} />
        <ChiefComplaint s={s} update={update} ro={ro} />
        <Hpi s={s} update={update} ro={ro} />
        <Ros s={s} update={update} ro={ro} />
        <History s={s} update={update} ro={ro} problems={enc.patient.conditions} />
        <MedsAllergies enc={enc} s={s} update={update} ro={ro} reload={reloadKeep} />
        <Exam s={s} update={update} ro={ro} telehealth={telehealth} />
        <Assessment
          s={s}
          update={update}
          ro={ro}
          diagnoses={enc.conditions}
          addDx={addDx}
          suggestions={suggest}
        />
        <Plan s={s} update={update} ro={ro} />
        <SignSection enc={enc} s={s} flush={flush} reload={reload} mine={mine} />
      </div>
      {(!ro || telehealth) && (
        <div className="stack">
          {telehealth && enc.session && <Telehealth enc={enc} onChange={reload} />}
          {!ro && (
            <AiScribe
              enc={enc}
              flush={flush}
              onDraft={(next, sug) => {
                setS(next);
                setSuggest(sug);
                setSaveState("saved");
              }}
            />
          )}
          {enc.ecrReports.map((r) => (
            <div key={r.id} className="alert warn">
              <b>Reportable condition: eCR sent.</b> {r.triggerDisplay} ({r.triggerCode}) →{" "}
              {r.reportability?.responsibleAgency ?? r.jurisdiction}. Status:{" "}
              {r.status.toLowerCase().replace("_", " ")}
              {r.reportability?.timeframe ? `, report ${r.reportability.timeframe.toLowerCase()}` : ""}.
            </div>
          ))}
        </div>
      )}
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
  if (error && !enc) return <ErrorNote error={error} />;
  if (!enc) return <div className="empty">Loading visit…</div>;
  const p = enc.patient;
  const open = enc.status === "OPEN";
  return (
    <>
      <div className="patient-banner">
        <div>
          <div className="name">
            <a href={`/app/patient/?id=${p.id}`}>
              {p.familyName}, {p.givenName}
            </a>
            {p.preferredName ? ` "${p.preferredName}"` : ""}
          </div>
          <div className="small muted mono">{p.mrn}</div>
        </div>
        <div>
          <div className="small muted">DOB</div>
          {fmtDate(p.birthDate)} ({age(p.birthDate)}y{p.sex ? `, ${p.sex[0]!.toUpperCase()}` : ""})
        </div>
        <div>
          <div className="small muted">Allergies</div>
          <AllergyChips allergies={p.allergies} />
        </div>
        {p.insurancePayer !== undefined && (
          <div>
            <div className="small muted">Insurance</div>
            {p.insurancePayer || <span className="muted">Self-pay</span>}
          </div>
        )}
        <div>
          <div className="small muted">Visit</div>
          {open && !enc.endedAt ? (
            <select
              aria-label="Visit type"
              value={enc.visitType}
              style={{ padding: "2px 6px", width: "auto" }}
              onChange={async (e) => {
                try {
                  await api("PATCH", `/encounters/${enc.id}`, { visitType: e.target.value });
                  await load();
                } catch (err) {
                  setError(errMsg(err));
                }
              }}
            >
              {VISIT_TYPES.map((v) => (
                <option key={v.key} value={v.key}>
                  {v.label}
                </option>
              ))}
            </select>
          ) : (
            (VISIT_TYPES.find((v) => v.key === enc.visitType)?.label ?? enc.visitType)
          )}{" "}
          · {MODE_LABEL[enc.mode]} · {fmtDateTime(enc.startedAt)}
        </div>
        {enc.appointment?.reason && (
          <div>
            <div className="small muted">Reason</div>
            {enc.appointment.reason}
          </div>
        )}
        <span className={`badge ${open ? "warn" : "ok"}`}>
          {enc.status.replaceAll("_", " ").toLowerCase()}
        </span>
        {enc.telehealthModifier && (
          <span className="badge grey">
            POS {enc.placeOfService} · modifier {enc.telehealthModifier}
          </span>
        )}
        <div style={{ flex: 1 }} />
        {open && !enc.endedAt && (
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
              Check out
            </button>
          </div>
        )}
      </div>
      <ErrorNote error={error} />
      <Workspace key={`${enc.notes[0]?.id}-${enc.notes[0]?.status}`} enc={enc} reload={load} />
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
