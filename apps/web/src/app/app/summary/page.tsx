"use client";

import { useEffect, useState } from "react";
import { VISIT_TYPES } from "@caregrid/shared/clinical-note";
import { Shell, useShell, ErrorNote } from "@/components/Shell";
import { age } from "@/components/Clinical";
import { api, fmtDate, fmtDateTime, MODE_LABEL } from "@/lib/api";
import { errMsg, queryParam } from "@/lib/hooks";

interface Enc {
  id: string;
  mode: string;
  visitType: string;
  status: string;
  startedAt: string;
  endedAt: string | null;
  placeOfService: string | null;
  telehealthModifier: string | null;
  patient: {
    id: string;
    mrn: string;
    givenName: string;
    familyName: string;
    birthDate: string;
    sex: string | null;
    phone: string | null;
    insurancePayer?: string | null;
    pharmacy: string | null;
    allergies: Array<{ id: string; substance: string; reaction: string | null; status: string }>;
    medications: Array<{
      id: string;
      name: string;
      dose: string | null;
      route: string | null;
      frequency: string | null;
      status: string;
    }>;
  };
  notes: Array<{
    status: string;
    authorUserId: string;
    subjective: string;
    objective: string;
    assessment: string;
    plan: string;
    signedAt: string | null;
    contentHash: string | null;
    aiModel: string | null;
    addenda: Array<{ id: string; text: string; createdAt: string }>;
  }>;
  conditions: Array<{ id: string; icd10: string; display: string }>;
}

function Summary() {
  const { me, ctx } = useShell();
  const id = queryParam("id") ?? "";
  const [enc, setEnc] = useState<Enc | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<Enc>("GET", `/encounters/${id}`)
      .then(setEnc)
      .catch((e) => setError(errMsg(e)));
  }, [id]);
  if (error) return <ErrorNote error={error} />;
  if (!enc) return <div className="empty">Loading…</div>;
  const p = enc.patient;
  const n = enc.notes[0];
  const org =
    me.contexts.find((c) => c.organizationId === ctx?.organizationId)?.organizationName ?? "CareGrid";
  const allergies = p.allergies.filter((a) => a.status === "active");
  const meds = p.medications.filter((m) => m.status === "active");
  return (
    <>
      <div className="row between no-print" style={{ marginBottom: 12 }}>
        <a className="btn" href={`/app/encounter/?id=${enc.id}`}>
          ← Back to visit
        </a>
        <button className="btn primary" onClick={() => window.print()}>
          Print / save as PDF
        </button>
      </div>
      <article className="summary-doc">
        <div className="row between" style={{ alignItems: "flex-start" }}>
          <div>
            <h1>Visit summary</h1>
            <div className="small muted">{org}</div>
          </div>
          <div className="small" style={{ textAlign: "right" }}>
            {VISIT_TYPES.find((v) => v.key === enc.visitType)?.label ?? "Visit"} · {MODE_LABEL[enc.mode]}
            <br />
            {fmtDateTime(enc.startedAt)}
            {enc.telehealthModifier && (
              <>
                <br />
                POS {enc.placeOfService}, modifier {enc.telehealthModifier}
              </>
            )}
          </div>
        </div>
        <h3>Patient</h3>
        <p>
          <b>
            {p.familyName}, {p.givenName}
          </b>{" "}
          · MRN {p.mrn} · DOB {fmtDate(p.birthDate)} ({age(p.birthDate)}y{p.sex ? `, ${p.sex}` : ""})
          {p.phone ? ` · ${p.phone}` : ""}
          {p.insurancePayer ? ` · ${p.insurancePayer}` : ""}
        </p>
        <h3>Allergies</h3>
        <p>
          {allergies.length
            ? allergies.map((a) => a.substance + (a.reaction ? ` (${a.reaction})` : "")).join("; ")
            : "Not recorded"}
        </p>
        <h3>Current medications</h3>
        <p>
          {meds.length
            ? meds.map((m) => [m.name, m.dose, m.route, m.frequency].filter(Boolean).join(" ")).join("\n")
            : "None recorded"}
        </p>
        {n ? (
          <>
            <h3>Subjective</h3>
            <p>{n.subjective || "—"}</p>
            <h3>Objective</h3>
            <p>{n.objective || "—"}</p>
            <h3>Assessment</h3>
            {enc.conditions.some((c) => !n.assessment.includes(c.icd10)) && (
              <p>
                Diagnoses:{" "}
                {enc.conditions
                  .filter((c) => !n.assessment.includes(c.icd10))
                  .map((c) => `${c.display} (${c.icd10})`)
                  .join("; ")}
              </p>
            )}
            <p>{n.assessment || "—"}</p>
            <h3>Plan</h3>
            <p>{n.plan || "—"}</p>
            {n.addenda.length > 0 && (
              <>
                <h3>Addenda</h3>
                {n.addenda.map((a) => (
                  <p key={a.id}>
                    <b>{fmtDateTime(a.createdAt)}:</b> {a.text}
                  </p>
                ))}
              </>
            )}
            <h3>Signature</h3>
            {n.status === "SIGNED" ? (
              <p>
                Electronically signed{n.authorUserId === me.user.id ? ` by ${me.user.displayName}` : ""} on{" "}
                {n.signedAt && fmtDateTime(n.signedAt)}.
                {n.aiModel ? " Drafted with AI assistance and reviewed by the clinician." : ""}
                {"\n"}
                <span className="small muted mono">Document hash {n.contentHash}</span>
              </p>
            ) : (
              <p className="muted">Draft: not yet signed.</p>
            )}
          </>
        ) : (
          <p className="muted">No note for this visit.</p>
        )}
        {p.pharmacy && <p className="small muted">Preferred pharmacy: {p.pharmacy}</p>}
      </article>
    </>
  );
}

export default function Page() {
  return (
    <Shell active="patients">
      <Summary />
    </Shell>
  );
}
