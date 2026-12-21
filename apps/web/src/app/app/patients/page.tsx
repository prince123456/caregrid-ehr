"use client";

import { useEffect, useState } from "react";
import { Shell, useShell, ErrorNote, Modal } from "@/components/Shell";
import { api, has } from "@/lib/api";
import { errMsg } from "@/lib/hooks";

interface Hit {
  id: string;
  mrn: string;
  restricted: boolean;
  displayName: string;
  birthDate?: string;
  sex?: string;
  state?: string;
  labels: string[];
}

function Register({ onClose, onDone }: { onClose: () => void; onDone: (id: string) => void }) {
  const [f, setF] = useState({ givenName: "", familyName: "", birthDate: "", sex: "unknown", state: "" });
  const [error, setError] = useState<string | null>(null);
  return (
    <Modal title="Register patient" onClose={onClose}>
      <ErrorNote error={error} />
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            const r = await api<{ id: string }>("POST", "/patients", { ...f, state: f.state || undefined });
            onDone(r.id);
          } catch (err) {
            setError(errMsg(err));
          }
        }}
      >
        <div className="grid two" style={{ gap: 10 }}>
          <div className="field">
            <label>First name</label>
            <input value={f.givenName} onChange={(e) => setF({ ...f, givenName: e.target.value })} required />
          </div>
          <div className="field">
            <label>Last name</label>
            <input
              value={f.familyName}
              onChange={(e) => setF({ ...f, familyName: e.target.value })}
              required
            />
          </div>
          <div className="field">
            <label>Date of birth</label>
            <input
              type="date"
              value={f.birthDate}
              onChange={(e) => setF({ ...f, birthDate: e.target.value })}
              required
            />
          </div>
          <div className="field">
            <label>Sex</label>
            <select value={f.sex} onChange={(e) => setF({ ...f, sex: e.target.value })}>
              <option value="female">Female</option>
              <option value="male">Male</option>
              <option value="other">Other</option>
              <option value="unknown">Unknown</option>
            </select>
          </div>
          <div className="field">
            <label>State of residence</label>
            <input
              maxLength={2}
              placeholder="CO"
              value={f.state}
              onChange={(e) => setF({ ...f, state: e.target.value.toUpperCase() })}
            />
          </div>
        </div>
        <p className="small muted">Demo: use made-up details only.</p>
        <button className="btn primary">Register</button>
      </form>
    </Modal>
  );
}

function Patients() {
  const { roles } = useShell();
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reg, setReg] = useState(false);
  async function search(query = q) {
    try {
      setHits(await api<Hit[]>("POST", "/patients/search", { query }));
      setError(null);
    } catch (e) {
      setError(errMsg(e));
    }
  }
  useEffect(() => {
    void search("");
  }, []);
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Patients</h1>
          <p className="muted">
            Searches are sent in the request body and audited; names never appear in URLs.
          </p>
        </div>
        {has(roles, "FRONT_DESK", "PHYSICIAN", "NURSE_PRACTITIONER", "PHYSICIAN_ASSISTANT") && (
          <button className="btn primary" onClick={() => setReg(true)}>
            Register patient
          </button>
        )}
      </div>
      <form
        className="row"
        style={{ marginBottom: 12 }}
        onSubmit={(e) => {
          e.preventDefault();
          void search();
        }}
      >
        <input
          placeholder="Last name, first name or MRN"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          style={{ maxWidth: 360 }}
        />
        <button className="btn">Search</button>
      </form>
      <ErrorNote error={error} />
      <div className="card flush">
        {hits && hits.length === 0 && <div className="empty">No patients found.</div>}
        {hits && hits.length > 0 && (
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>MRN</th>
                <th>Date of birth</th>
                <th>Sex</th>
                <th>State</th>
                <th>Flags</th>
              </tr>
            </thead>
            <tbody>
              {hits.map((h) => (
                <tr
                  key={h.id}
                  className="click"
                  onClick={() => (window.location.href = `/app/patient/?id=${h.id}`)}
                >
                  <td>
                    <b>{h.displayName}</b>
                  </td>
                  <td className="mono">{h.mrn}</td>
                  <td>{h.birthDate ?? "—"}</td>
                  <td>{h.sex ?? "—"}</td>
                  <td>{h.state ?? "—"}</td>
                  <td>
                    {h.labels.map((l) => (
                      <span key={l} className="badge warn" style={{ marginRight: 4 }}>
                        {l.replace("_", " ").toLowerCase()}
                      </span>
                    ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {reg && (
        <Register
          onClose={() => setReg(false)}
          onDone={(id) => (window.location.href = `/app/patient/?id=${id}`)}
        />
      )}
    </>
  );
}

export default function Page() {
  return (
    <Shell active="patients">
      <Patients />
    </Shell>
  );
}
