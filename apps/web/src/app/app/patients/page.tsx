"use client";

import { useEffect, useState } from "react";
import { Shell, useShell, ErrorNote } from "@/components/Shell";
import { api, fmtDate, fmtDateTime, has } from "@/lib/api";
import { errMsg } from "@/lib/hooks";

interface Hit {
  id: string;
  mrn: string;
  restricted: boolean;
  displayName: string;
  birthDate?: string;
  sex?: string | null;
  state?: string | null;
  phone?: string | null;
  lastVisitAt?: string | null;
  nextAppointmentAt?: string | null;
  labels: string[];
}
type Filter = "all" | "today" | "recent";
const FILTERS: Array<[Filter, string]> = [
  ["today", "Today's patients"],
  ["recent", "Seen in last 30 days"],
  ["all", "All patients"],
];

function age(dob: string) {
  const d = new Date(`${dob}T00:00:00`);
  const n = new Date();
  return (
    n.getFullYear() - d.getFullYear() - (n < new Date(n.getFullYear(), d.getMonth(), d.getDate()) ? 1 : 0)
  );
}
const SEX: Record<string, string> = { female: "F", male: "M", other: "O", unknown: "U" };

function Patients() {
  const { roles } = useShell();
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function search(query = q, f = filter) {
    try {
      setHits(await api<Hit[]>("POST", "/patients/search", { query, filter: f }));
      setError(null);
    } catch (e) {
      setError(errMsg(e));
    }
  }
  useEffect(() => {
    void search("", "all");
  }, []);
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Patients</h1>
          <p className="muted">
            Search by name, MRN or phone. Searches are audited and never put names in the URL.
          </p>
        </div>
        {has(roles, "FRONT_DESK", "PHYSICIAN", "NURSE_PRACTITIONER", "PHYSICIAN_ASSISTANT") && (
          <a className="btn primary" href="/app/register/">
            + Register new patient
          </a>
        )}
      </div>
      <div className="row between" style={{ marginBottom: 12, flexWrap: "wrap", gap: 10 }}>
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            void search();
          }}
        >
          <input
            placeholder="Last name, first name, MRN or phone"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            style={{ width: 320 }}
            aria-label="Search patients"
          />
          <button className="btn">Search</button>
          {q && (
            <button
              type="button"
              className="btn ghost"
              onClick={() => {
                setQ("");
                void search("");
              }}
            >
              Clear
            </button>
          )}
        </form>
        <div className="filters" role="tablist">
          {FILTERS.map(([k, label]) => (
            <button
              key={k}
              className={filter === k ? "on" : ""}
              onClick={() => {
                setFilter(k);
                void search(q, k);
              }}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <ErrorNote error={error} />
      <div className="card flush">
        {!hits && <div className="empty">Loading…</div>}
        {hits && hits.length === 0 && (
          <div className="empty">
            No patients found.{" "}
            {q && (
              <a href="/app/register/" className="btn sm" style={{ marginLeft: 8 }}>
                Register a new patient
              </a>
            )}
          </div>
        )}
        {hits && hits.length > 0 && (
          <table>
            <thead>
              <tr>
                <th>Patient</th>
                <th>MRN</th>
                <th>DOB (age)</th>
                <th>Sex</th>
                <th>Phone</th>
                <th>Last visit</th>
                <th>Next appointment</th>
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
                  <td>{h.birthDate ? `${fmtDate(`${h.birthDate}T12:00:00`)} (${age(h.birthDate)})` : "—"}</td>
                  <td>{h.sex ? (SEX[h.sex] ?? h.sex) : "—"}</td>
                  <td>{h.phone ?? "—"}</td>
                  <td>{h.lastVisitAt ? fmtDate(h.lastVisitAt) : <span className="muted">—</span>}</td>
                  <td>
                    {h.nextAppointmentAt ? (
                      fmtDateTime(h.nextAppointmentAt)
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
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
      {hits && hits.length === 50 && (
        <p className="small muted" style={{ marginTop: 8 }}>
          Showing the first 50 matches. Narrow the search to see more.
        </p>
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
