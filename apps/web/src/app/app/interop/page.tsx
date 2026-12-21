"use client";

import { useState } from "react";
import { Shell, ErrorNote } from "@/components/Shell";
import { api } from "@/lib/api";
import { errMsg, useApi } from "@/lib/hooks";

interface Hit {
  id: string;
  displayName: string;
  mrn: string;
  restricted: boolean;
}
const RESOURCES = ["Patient", "Encounter", "Condition", "Observation", "DocumentReference"];

function Interop() {
  const [patients, setPatients] = useState<Hit[] | null>(null);
  const [pid, setPid] = useState("");
  const [res, setRes] = useState("Patient");
  const [out, setOut] = useState<unknown>(null);
  const [url, setUrl] = useState("");
  const [error, setError] = useState<string | null>(null);
  const { data: meta } = useApi<{ fhirVersion: string; rest: Array<{ resource: Array<{ type: string }> }> }>(
    "/fhir/r4/metadata",
  );
  async function loadPatients() {
    try {
      setPatients((await api<Hit[]>("POST", "/patients/search", { query: "" })).filter((p) => !p.restricted));
    } catch (e) {
      setError(errMsg(e));
    }
  }
  async function run() {
    const path = res === "Patient" ? `/fhir/r4/Patient/${pid}` : `/fhir/r4/${res}?patient=${pid}`;
    setUrl(`GET /api/v1${path}`);
    try {
      setOut(await api("GET", path));
      setError(null);
    } catch (e) {
      setOut(null);
      setError(errMsg(e));
    }
  }
  if (patients === null) void loadPatients();
  return (
    <>
      <div className="page-head">
        <div>
          <h1>FHIR R4 API</h1>
          <p className="muted">
            US Core resources over the same access checks and audit as the app. FHIR {meta?.fhirVersion}.
            SMART on FHIR app launch comes in Release 2.
          </p>
        </div>
        <a className="btn" href="/api/v1/fhir/r4/metadata" target="_blank">
          CapabilityStatement
        </a>
      </div>
      <div className="card" style={{ marginBottom: 16 }}>
        <div className="row">
          <select value={pid} onChange={(e) => setPid(e.target.value)} style={{ maxWidth: 280 }}>
            <option value="">Choose a patient…</option>
            {patients?.map((p) => (
              <option key={p.id} value={p.id}>
                {p.displayName} ({p.mrn})
              </option>
            ))}
          </select>
          <select value={res} onChange={(e) => setRes(e.target.value)} style={{ maxWidth: 200 }}>
            {RESOURCES.map((r) => (
              <option key={r}>{r}</option>
            ))}
          </select>
          <button className="btn primary" disabled={!pid} onClick={run}>
            Send request
          </button>
        </div>
        {url && (
          <p className="mono muted" style={{ marginTop: 8 }}>
            {url}
          </p>
        )}
      </div>
      <ErrorNote error={error} />
      {out !== null && (
        <div className="card">
          <pre className="mono" style={{ whiteSpace: "pre-wrap", margin: 0 }}>
            {JSON.stringify(out, null, 2)}
          </pre>
        </div>
      )}
    </>
  );
}

export default function Page() {
  return (
    <Shell active="interop">
      <Interop />
    </Shell>
  );
}
