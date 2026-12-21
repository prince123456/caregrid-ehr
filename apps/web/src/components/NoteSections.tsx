"use client";

/**
 * Editors for the structured visit note: chief complaint, HPI, ROS, history, medications and
 * allergies review, physical exam, assessment and plan. Each editor gets the current sections and
 * an `update` function; the visit page autosaves.
 */
import { useState } from "react";
import {
  COMMON_ICD10,
  EXAM_SYSTEMS,
  HPI_ELEMENTS,
  ROS_SYSTEMS,
  type NoteSections,
} from "@caregrid/shared/clinical-note";

export type Update = (fn: (s: NoteSections) => NoteSections) => void;

export function Section({
  id,
  title,
  actions,
  children,
}: {
  id: string;
  title: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section id={id} className="card note-section">
      <h2>
        <span>{title}</span>
        {actions && <span className="row">{actions}</span>}
      </h2>
      {children}
    </section>
  );
}

function Seg<T extends string>({
  value,
  options,
  onChange,
  disabled,
}: {
  value: T;
  options: Array<[T, string]>;
  onChange: (v: T) => void;
  disabled?: boolean;
}) {
  return (
    <span className="seg" role="radiogroup">
      {options.map(([k, label]) => (
        <button
          type="button"
          key={k}
          role="radio"
          aria-checked={value === k}
          className={`${k} ${value === k ? "on" : ""}`}
          disabled={disabled}
          onClick={() => onChange(k)}
        >
          {label}
        </button>
      ))}
    </span>
  );
}

export function ChiefComplaint({ s, update, ro }: { s: NoteSections; update: Update; ro: boolean }) {
  return (
    <Section id="cc" title="Chief complaint">
      <input
        aria-label="Chief complaint"
        placeholder="Reason for visit in the patient's words, e.g. Sore throat for 3 days"
        value={s.cc}
        readOnly={ro}
        maxLength={300}
        onChange={(e) => update((x) => ({ ...x, cc: e.target.value }))}
      />
    </Section>
  );
}

export function Hpi({ s, update, ro }: { s: NoteSections; update: Update; ro: boolean }) {
  return (
    <Section id="hpi" title="History of present illness">
      <textarea
        aria-label="HPI narrative"
        placeholder="Narrative: who, what, when, how it has changed, what has been tried…"
        value={s.hpi.narrative}
        readOnly={ro}
        style={{ minHeight: 90 }}
        onChange={(e) => update((x) => ({ ...x, hpi: { ...x.hpi, narrative: e.target.value } }))}
      />
      <div className="grid form" style={{ marginTop: 10 }}>
        {HPI_ELEMENTS.map((el) => (
          <div className="field" key={el.key}>
            <label htmlFor={`hpi-${el.key}`}>{el.label}</label>
            <input
              id={`hpi-${el.key}`}
              value={s.hpi[el.key]}
              readOnly={ro}
              maxLength={300}
              onChange={(e) => update((x) => ({ ...x, hpi: { ...x.hpi, [el.key]: e.target.value } }))}
            />
          </div>
        ))}
      </div>
    </Section>
  );
}

export function Ros({ s, update, ro }: { s: NoteSections; update: Update; ro: boolean }) {
  const setAll = (status: "neg" | "nr") =>
    update((x) => ({
      ...x,
      ros: Object.fromEntries(
        ROS_SYSTEMS.map((r) => {
          const cur = x.ros[r.key];
          // Never overwrite a positive finding.
          if (cur?.status === "pos") return [r.key, cur];
          return [r.key, { status, note: "" }];
        }),
      ),
    }));
  return (
    <Section
      id="ros"
      title="Review of systems"
      actions={
        !ro && (
          <>
            <button type="button" className="btn sm" onClick={() => setAll("neg")}>
              All others negative
            </button>
            <button type="button" className="btn sm ghost" onClick={() => setAll("nr")}>
              Reset
            </button>
          </>
        )
      }
    >
      {ROS_SYSTEMS.map((r) => {
        const cur = s.ros[r.key] ?? { status: "nr" as const, note: "" };
        return (
          <div className="sys-row" key={r.key}>
            <b className="small">{r.label}</b>
            <Seg
              value={cur.status}
              disabled={ro}
              options={[
                ["neg", "Denies"],
                ["pos", "Reports"],
                ["nr", "Not asked"],
              ]}
              onChange={(status) => update((x) => ({ ...x, ros: { ...x.ros, [r.key]: { ...cur, status } } }))}
            />
            <input
              aria-label={`${r.label} ROS details`}
              placeholder={
                cur.status === "pos" ? "Describe the symptom" : cur.status === "neg" ? r.negative : ""
              }
              value={cur.note}
              readOnly={ro}
              maxLength={500}
              onChange={(e) =>
                update((x) => ({
                  ...x,
                  ros: {
                    ...x.ros,
                    [r.key]: { status: cur.status === "nr" ? "pos" : cur.status, note: e.target.value },
                  },
                }))
              }
            />
          </div>
        );
      })}
    </Section>
  );
}

export function History({
  s,
  update,
  ro,
  problems,
}: {
  s: NoteSections;
  update: Update;
  ro: boolean;
  problems: Array<{ icd10: string; display: string }>;
}) {
  const sh = (k: keyof NoteSections["sh"], label: string, placeholder: string) => (
    <div className="field">
      <label htmlFor={`sh-${k}`}>{label}</label>
      <input
        id={`sh-${k}`}
        value={s.sh[k]}
        placeholder={placeholder}
        readOnly={ro}
        onChange={(e) => update((x) => ({ ...x, sh: { ...x.sh, [k]: e.target.value } }))}
      />
    </div>
  );
  return (
    <Section
      id="history"
      title="Past, family and social history"
      actions={
        !ro &&
        problems.length > 0 && (
          <button
            type="button"
            className="btn sm"
            onClick={() =>
              update((x) => {
                const lines = problems
                  .map((p) => `${p.display} (${p.icd10})`)
                  .filter((l) => !x.pmh.includes(l));
                return { ...x, pmh: [x.pmh.trim(), ...lines].filter(Boolean).join("\n") };
              })
            }
          >
            Import problem list
          </button>
        )
      }
    >
      <div className="grid two" style={{ gap: 12 }}>
        <div className="field">
          <label htmlFor="pmh">Past medical history</label>
          <textarea
            id="pmh"
            value={s.pmh}
            readOnly={ro}
            placeholder="Chronic conditions, hospitalizations"
            onChange={(e) => update((x) => ({ ...x, pmh: e.target.value }))}
          />
        </div>
        <div className="field">
          <label htmlFor="psh">Past surgical history</label>
          <textarea
            id="psh"
            value={s.psh}
            readOnly={ro}
            placeholder="Procedures and years"
            onChange={(e) => update((x) => ({ ...x, psh: e.target.value }))}
          />
        </div>
      </div>
      <div className="field">
        <label htmlFor="fh">Family history</label>
        <textarea
          id="fh"
          value={s.fh}
          readOnly={ro}
          placeholder="e.g. Father: hypertension, MI at 60. Mother: type 2 diabetes."
          style={{ minHeight: 50 }}
          onChange={(e) => update((x) => ({ ...x, fh: e.target.value }))}
        />
      </div>
      <label style={{ marginTop: 8 }}>Social history</label>
      <div className="grid form">
        {sh("tobacco", "Tobacco", "Never / former / current, packs per day")}
        {sh("alcohol", "Alcohol", "Drinks per week")}
        {sh("drugs", "Recreational drugs", "None")}
        {sh("occupation", "Occupation", "")}
      </div>
      <div className="field">
        <label htmlFor="sh-notes">Other social history</label>
        <input
          id="sh-notes"
          value={s.sh.notes}
          readOnly={ro}
          placeholder="Living situation, exercise, diet, sexual history"
          onChange={(e) => update((x) => ({ ...x, sh: { ...x.sh, notes: e.target.value } }))}
        />
      </div>
    </Section>
  );
}

export function Exam({
  s,
  update,
  ro,
  telehealth,
}: {
  s: NoteSections;
  update: Update;
  ro: boolean;
  telehealth: boolean;
}) {
  const setAll = (status: "normal" | "nr") =>
    update((x) => ({
      ...x,
      exam: Object.fromEntries(
        EXAM_SYSTEMS.map((e) => {
          const cur = x.exam[e.key];
          if (cur?.status === "abnormal") return [e.key, cur];
          return [e.key, { status, note: "" }];
        }),
      ),
    }));
  return (
    <Section
      id="exam"
      title="Physical exam"
      actions={
        !ro && (
          <>
            <button type="button" className="btn sm" onClick={() => setAll("normal")}>
              All others normal
            </button>
            <button type="button" className="btn sm ghost" onClick={() => setAll("nr")}>
              Reset
            </button>
          </>
        )
      }
    >
      {telehealth && (
        <p className="small muted" style={{ marginTop: 0 }}>
          Telehealth visit: document only what you can observe on video.
        </p>
      )}
      {EXAM_SYSTEMS.map((sys) => {
        const cur = s.exam[sys.key] ?? { status: "nr" as const, note: "" };
        return (
          <div className="sys-row" key={sys.key}>
            <b className="small">{sys.label}</b>
            <Seg
              value={cur.status}
              disabled={ro}
              options={[
                ["normal", "Normal"],
                ["abnormal", "Abnormal"],
                ["nr", "Not examined"],
              ]}
              onChange={(status) =>
                update((x) => ({ ...x, exam: { ...x.exam, [sys.key]: { ...cur, status } } }))
              }
            />
            <input
              aria-label={`${sys.label} exam findings`}
              placeholder={
                cur.status === "abnormal" ? "Describe the finding" : cur.status === "normal" ? sys.normal : ""
              }
              value={cur.note}
              readOnly={ro}
              maxLength={1000}
              onChange={(e) =>
                update((x) => ({
                  ...x,
                  exam: {
                    ...x.exam,
                    [sys.key]: {
                      status: cur.status === "nr" ? "abnormal" : cur.status,
                      note: e.target.value,
                    },
                  },
                }))
              }
            />
          </div>
        );
      })}
      <div className="field" style={{ marginTop: 10 }}>
        <label htmlFor="examNotes">Additional findings</label>
        <textarea
          id="examNotes"
          value={s.examNotes}
          readOnly={ro}
          style={{ minHeight: 50 }}
          onChange={(e) => update((x) => ({ ...x, examNotes: e.target.value }))}
        />
      </div>
    </Section>
  );
}

export function Assessment({
  s,
  update,
  ro,
  diagnoses,
  addDx,
  suggestions,
}: {
  s: NoteSections;
  update: Update;
  ro: boolean;
  diagnoses: Array<{ id: string; icd10: string; display: string }>;
  addDx: (code: string, display: string) => Promise<void>;
  suggestions: Array<{ code: string; display: string }>;
}) {
  const [q, setQ] = useState("");
  const [custom, setCustom] = useState({ code: "", display: "" });
  const term = q.trim().toLowerCase();
  const matches = term
    ? COMMON_ICD10.filter(
        (c) => c.code.toLowerCase().startsWith(term) || c.display.toLowerCase().includes(term),
      ).slice(0, 8)
    : [];
  const have = new Set(diagnoses.map((d) => d.icd10));
  return (
    <Section id="assessment" title="Assessment and diagnoses">
      <label>Visit diagnoses (ICD-10-CM)</label>
      {diagnoses.length === 0 ? (
        <p className="small muted">
          No diagnoses yet. Diagnoses also feed billing and public-health reporting (eCR).
        </p>
      ) : (
        <table style={{ marginBottom: 8 }}>
          <tbody>
            {diagnoses.map((d, i) => (
              <tr key={d.id}>
                <td style={{ width: 24 }}>{i + 1}.</td>
                <td className="mono" style={{ width: 90 }}>
                  {d.icd10}
                </td>
                <td>{d.display}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {!ro && (
        <>
          {suggestions.filter((x) => !have.has(x.code)).length > 0 && (
            <div className="small" style={{ marginBottom: 8 }}>
              AI suggestions (review before adding):{" "}
              {suggestions
                .filter((x) => !have.has(x.code))
                .map((x) => (
                  <button
                    key={x.code}
                    type="button"
                    className="btn sm"
                    style={{ margin: 2 }}
                    onClick={() => addDx(x.code, x.display)}
                  >
                    + {x.code} {x.display}
                  </button>
                ))}
            </div>
          )}
          <input
            aria-label="Search diagnoses"
            placeholder="Search common diagnoses by name or code, e.g. pharyngitis or J02"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          {matches.length > 0 && (
            <div className="stack" style={{ gap: 2, marginTop: 4 }}>
              {matches.map((m) => (
                <button
                  type="button"
                  key={m.code}
                  className="btn sm ghost"
                  style={{ justifyContent: "flex-start" }}
                  disabled={have.has(m.code)}
                  onClick={async () => {
                    await addDx(m.code, m.display);
                    setQ("");
                  }}
                >
                  <span className="mono">{m.code}</span> {m.display} {have.has(m.code) ? "(added)" : ""}
                </button>
              ))}
            </div>
          )}
          <form
            className="row inline-form"
            style={{ marginTop: 6 }}
            onSubmit={async (e) => {
              e.preventDefault();
              await addDx(custom.code, custom.display);
              setCustom({ code: "", display: "" });
            }}
          >
            <input
              placeholder="Other ICD-10 code"
              value={custom.code}
              onChange={(e) => setCustom({ ...custom, code: e.target.value })}
              style={{ width: 150 }}
              required
            />
            <input
              placeholder="Description"
              value={custom.display}
              onChange={(e) => setCustom({ ...custom, display: e.target.value })}
              required
            />
            <button className="btn sm">Add</button>
          </form>
        </>
      )}
      <div className="field" style={{ marginTop: 12 }}>
        <label htmlFor="assessment-text" className="req">
          Assessment
        </label>
        <textarea
          id="assessment-text"
          value={s.assessment}
          readOnly={ro}
          placeholder="Clinical impression and reasoning for each problem"
          style={{ minHeight: 90 }}
          onChange={(e) => update((x) => ({ ...x, assessment: e.target.value }))}
        />
        {!ro && diagnoses.length > 0 && (
          <button
            type="button"
            className="btn sm"
            style={{ marginTop: 6 }}
            onClick={() =>
              update((x) => {
                const lines = diagnoses
                  .map((d, i) => `${i + 1}. ${d.display} (${d.icd10})`)
                  .filter((l) => !x.assessment.includes(l.slice(3)));
                return { ...x, assessment: [x.assessment.trim(), ...lines].filter(Boolean).join("\n") };
              })
            }
          >
            Insert diagnoses
          </button>
        )}
      </div>
    </Section>
  );
}

export function Plan({ s, update, ro }: { s: NoteSections; update: Update; ro: boolean }) {
  const f = (k: keyof NoteSections["plan"], label: string, placeholder: string, rows = 50) => (
    <div className="field">
      <label htmlFor={`plan-${k}`}>{label}</label>
      <textarea
        id={`plan-${k}`}
        value={s.plan[k]}
        readOnly={ro}
        placeholder={placeholder}
        style={{ minHeight: rows }}
        onChange={(e) => update((x) => ({ ...x, plan: { ...x.plan, [k]: e.target.value } }))}
      />
    </div>
  );
  return (
    <Section id="plan" title="Plan">
      {f("narrative", "Plan of care", "Management for each problem", 80)}
      <div className="grid two" style={{ gap: 12 }}>
        {f("orders", "Orders (labs, imaging, referrals)", "e.g. Rapid strep test, CBC, chest X-ray")}
        {f("medications", "Prescriptions", "e.g. Amoxicillin 500 mg PO BID x 10 days #20, 0 refills")}
      </div>
      <div className="grid two" style={{ gap: 12 }}>
        {f("education", "Patient education", "Instructions and return precautions")}
        <div className="field">
          <label htmlFor="plan-followUp">Follow-up</label>
          <select
            aria-label="Quick follow-up"
            disabled={ro}
            value=""
            onChange={(e) =>
              e.target.value && update((x) => ({ ...x, plan: { ...x.plan, followUp: e.target.value } }))
            }
            style={{ marginBottom: 6 }}
          >
            <option value="">Quick pick…</option>
            {["As needed", "1 week", "2 weeks", "1 month", "3 months", "6 months", "1 year"].map((v) => (
              <option key={v}>{v}</option>
            ))}
          </select>
          <input
            id="plan-followUp"
            value={s.plan.followUp}
            readOnly={ro}
            onChange={(e) => update((x) => ({ ...x, plan: { ...x.plan, followUp: e.target.value } }))}
          />
        </div>
      </div>
    </Section>
  );
}
