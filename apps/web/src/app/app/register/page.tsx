"use client";

import { useEffect, useState } from "react";
import { Shell, useShell, ErrorNote } from "@/components/Shell";
import { api, has } from "@/lib/api";
import { errMsg, queryParam } from "@/lib/hooks";

const US_STATES =
  "AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY".split(
    " ",
  );
const LANGUAGES = [
  ["en", "English"],
  ["es", "Spanish"],
  ["zh", "Chinese"],
  ["vi", "Vietnamese"],
  ["ar", "Arabic"],
  ["hi", "Hindi"],
  ["gu", "Gujarati"],
  ["fr", "French"],
  ["ru", "Russian"],
  ["other", "Other"],
] as const;
const RACES = [
  "American Indian or Alaska Native",
  "Asian",
  "Black or African American",
  "Native Hawaiian or Other Pacific Islander",
  "White",
  "Other",
  "Declined to answer",
];
const ETHNICITIES = ["Hispanic or Latino", "Not Hispanic or Latino", "Declined to answer"];
const MARITAL = ["Single", "Married", "Domestic partner", "Divorced", "Separated", "Widowed", "Unknown"];
const RELATIONS = ["Spouse", "Parent", "Child", "Sibling", "Partner", "Friend", "Guardian", "Other"];

type Form = Record<string, string>;
const EMPTY: Form = {
  givenName: "",
  middleName: "",
  familyName: "",
  preferredName: "",
  birthDate: "",
  sex: "unknown",
  genderIdentity: "",
  maritalStatus: "",
  race: "",
  ethnicity: "",
  preferredLanguage: "en",
  phone: "",
  email: "",
  addressLine1: "",
  addressLine2: "",
  city: "",
  state: "",
  postalCode: "",
  emergencyName: "",
  emergencyRelation: "",
  emergencyPhone: "",
  pharmacy: "",
  insurancePayer: "",
  insuranceMemberId: "",
  insuranceGroup: "",
  insuranceSubscriber: "",
};
const INSURANCE = ["insurancePayer", "insuranceMemberId", "insuranceGroup", "insuranceSubscriber"];

function Field({
  label,
  k,
  f,
  set,
  required,
  type = "text",
  placeholder,
  options,
  maxLength,
}: {
  label: string;
  k: string;
  f: Form;
  set: (k: string, v: string) => void;
  required?: boolean;
  type?: string;
  placeholder?: string;
  options?: ReadonlyArray<string | readonly [string, string]>;
  maxLength?: number;
}) {
  const id = `f-${k}`;
  return (
    <div className="field">
      <label htmlFor={id} className={required ? "req" : ""}>
        {label}
      </label>
      {options ? (
        <select id={id} value={f[k]} onChange={(e) => set(k, e.target.value)} required={required}>
          {!required && <option value="">—</option>}
          {options.map((o) => {
            const [v, l] = typeof o === "string" ? [o, o] : o;
            return (
              <option key={v} value={v}>
                {l}
              </option>
            );
          })}
        </select>
      ) : (
        <input
          id={id}
          type={type}
          value={f[k]}
          placeholder={placeholder}
          maxLength={maxLength}
          required={required}
          onChange={(e) => set(k, e.target.value)}
        />
      )}
    </div>
  );
}

function Register() {
  const { roles } = useShell();
  const editId = queryParam("id");
  const [f, setF] = useState<Form>(EMPTY);
  const [loaded, setLoaded] = useState(!editId);
  const [mrn, setMrn] = useState<string | null>(null);
  const [allergies, setAllergies] = useState<Array<{ substance: string; reaction: string }>>([]);
  const [nka, setNka] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const insuranceAllowed = has(roles, "FRONT_DESK", "BILLING_SPECIALIST");
  const set = (k: string, v: string) => setF((cur) => ({ ...cur, [k]: v }));

  useEffect(() => {
    if (!editId) return;
    api<Record<string, unknown>>("GET", `/patients/${editId}/profile`)
      .then((p) => {
        const next: Form = { ...EMPTY };
        for (const k of Object.keys(EMPTY)) {
          const v = p[k];
          if (typeof v === "string") next[k] = k === "birthDate" ? v.slice(0, 10) : v;
        }
        setF(next);
        setMrn(String(p.mrn));
        setLoaded(true);
      })
      .catch((e) => setError(errMsg(e)));
  }, [editId]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const body: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(f)) {
      if (!insuranceAllowed && INSURANCE.includes(k)) continue;
      if (v.trim()) body[k] = v.trim();
    }
    try {
      if (editId) {
        await api("PATCH", `/patients/${editId}`, body);
        window.location.href = `/app/patient/?id=${editId}`;
      } else {
        const r = await api<{ id: string }>("POST", "/patients", {
          ...body,
          noKnownAllergies: nka,
          allergies: nka ? [] : allergies.filter((a) => a.substance.trim()),
        });
        window.location.href = `/app/patient/?id=${r.id}`;
      }
    } catch (err) {
      setError(errMsg(err));
      setBusy(false);
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  }

  if (!loaded) return error ? <ErrorNote error={error} /> : <div className="empty">Loading…</div>;
  const p = { f, set };
  return (
    <form onSubmit={submit}>
      <div className="page-head">
        <div>
          <h1>{editId ? "Edit demographics" : "Register new patient"}</h1>
          <p className="muted">
            {editId ? `MRN ${mrn}. ` : "An MRN is assigned when you save. "}Fields marked * are required. Demo
            environment: use made-up details only.
          </p>
        </div>
        <div className="row">
          <a className="btn" href={editId ? `/app/patient/?id=${editId}` : "/app/patients/"}>
            Cancel
          </a>
          <button className="btn primary" disabled={busy}>
            {busy ? "Saving…" : editId ? "Save changes" : "Register patient"}
          </button>
        </div>
      </div>
      <ErrorNote error={error} />

      <div className="card form-section">
        <h2>Patient</h2>
        <div className="grid form">
          <Field label="First name" k="givenName" required {...p} />
          <Field label="Middle name" k="middleName" {...p} />
          <Field label="Last name" k="familyName" required {...p} />
          <Field label="Preferred name" k="preferredName" {...p} />
          <Field label="Date of birth" k="birthDate" type="date" required {...p} />
          <Field
            label="Sex assigned at birth"
            k="sex"
            required
            options={[
              ["female", "Female"],
              ["male", "Male"],
              ["other", "Other"],
              ["unknown", "Unknown"],
            ]}
            {...p}
          />
          <Field label="Gender identity" k="genderIdentity" placeholder="Optional" {...p} />
          <Field label="Marital status" k="maritalStatus" options={MARITAL} {...p} />
          <Field label="Preferred language" k="preferredLanguage" required options={LANGUAGES} {...p} />
          <Field label="Race" k="race" options={RACES} {...p} />
          <Field label="Ethnicity" k="ethnicity" options={ETHNICITIES} {...p} />
        </div>
      </div>

      <div className="grid two">
        <div className="card form-section">
          <h2>Contact and address</h2>
          <div className="grid form">
            <Field label="Mobile phone" k="phone" type="tel" placeholder="(555) 010-0000" {...p} />
            <Field label="Email" k="email" type="email" {...p} />
          </div>
          <div className="grid form">
            <Field label="Address line 1" k="addressLine1" {...p} />
            <Field label="Address line 2" k="addressLine2" {...p} />
          </div>
          <div className="grid form">
            <Field label="City" k="city" {...p} />
            <Field label="State" k="state" options={US_STATES} {...p} />
            <Field label="ZIP" k="postalCode" maxLength={10} {...p} />
          </div>
          <p className="small muted">The state is used for telehealth licensure checks.</p>
        </div>

        <div className="card form-section">
          <h2>Emergency contact</h2>
          <div className="grid form">
            <Field label="Name" k="emergencyName" {...p} />
            <Field label="Relationship" k="emergencyRelation" options={RELATIONS} {...p} />
            <Field label="Phone" k="emergencyPhone" type="tel" {...p} />
          </div>
          <h2 style={{ marginTop: 16 }}>Preferred pharmacy</h2>
          <Field
            label="Pharmacy name and location"
            k="pharmacy"
            placeholder="e.g. Main St Pharmacy, Denver"
            {...p}
          />
        </div>
      </div>

      <div className="grid two">
        <div className="card form-section">
          <h2>Insurance</h2>
          {insuranceAllowed ? (
            <div className="grid form">
              <Field label="Payer / plan" k="insurancePayer" placeholder="e.g. Demo Health PPO" {...p} />
              <Field label="Member ID" k="insuranceMemberId" {...p} />
              <Field label="Group number" k="insuranceGroup" {...p} />
              <Field label="Subscriber (if not patient)" k="insuranceSubscriber" {...p} />
            </div>
          ) : (
            <p className="muted small">Insurance details are entered by the front desk or billing team.</p>
          )}
        </div>

        {!editId && (
          <div className="card form-section">
            <h2>Allergies</h2>
            <label className="check">
              <input type="checkbox" checked={nka} onChange={(e) => setNka(e.target.checked)} /> No known drug
              allergies (NKDA)
            </label>
            {!nka && (
              <div className="stack" style={{ marginTop: 8 }}>
                {allergies.map((a, i) => (
                  <div key={i} className="row inline-form">
                    <input
                      placeholder="Substance, e.g. Penicillin"
                      value={a.substance}
                      onChange={(e) =>
                        setAllergies(
                          allergies.map((x, j) => (j === i ? { ...x, substance: e.target.value } : x)),
                        )
                      }
                    />
                    <input
                      placeholder="Reaction, e.g. Hives"
                      value={a.reaction}
                      onChange={(e) =>
                        setAllergies(
                          allergies.map((x, j) => (j === i ? { ...x, reaction: e.target.value } : x)),
                        )
                      }
                    />
                    <button
                      type="button"
                      className="btn sm"
                      onClick={() => setAllergies(allergies.filter((_, j) => j !== i))}
                    >
                      Remove
                    </button>
                  </div>
                ))}
                <div>
                  <button
                    type="button"
                    className="btn sm"
                    onClick={() => setAllergies([...allergies, { substance: "", reaction: "" }])}
                  >
                    + Add allergy
                  </button>
                </div>
                {allergies.length === 0 && (
                  <p className="small muted">
                    Leave empty if not yet asked; the clinician will review allergies at the visit.
                  </p>
                )}
              </div>
            )}
          </div>
        )}
      </div>
      <div className="row" style={{ justifyContent: "flex-end" }}>
        <button className="btn primary" disabled={busy}>
          {busy ? "Saving…" : editId ? "Save changes" : "Register patient"}
        </button>
      </div>
    </form>
  );
}

export default function Page() {
  return (
    <Shell active="patients">
      <Register />
    </Shell>
  );
}
