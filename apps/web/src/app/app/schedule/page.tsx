"use client";

import { useState } from "react";
import { Shell, useShell, ErrorNote, Modal } from "@/components/Shell";
import { StartVisitButton } from "@/components/StartVisit";
import { api, fmtTime, has, MODE_LABEL } from "@/lib/api";
import { errMsg, useApi } from "@/lib/hooks";

interface Appt {
  id: string;
  startsAt: string;
  endsAt: string;
  mode: string;
  status: string;
  reason: string | null;
  facilityId: string;
  providerUserId: string;
  patient: { id: string; displayName: string; mrn: string };
  encounter: { id: string; status: string } | null;
}
interface Provider {
  id: string;
  displayName: string;
  roles: string[];
  facilityIds: (string | null)[];
}
interface Facility {
  id: string;
  name: string;
  state: string;
}
interface PatientHit {
  id: string;
  displayName: string;
  mrn: string;
  restricted: boolean;
}

function BookModal({
  onClose,
  onBooked,
  providers,
  facilities,
  defaultFacility,
}: {
  onClose: () => void;
  onBooked: () => void;
  providers: Provider[];
  facilities: Facility[];
  defaultFacility: string | null;
}) {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<PatientHit[]>([]);
  const [patient, setPatient] = useState<PatientHit | null>(null);
  const [facilityId, setFacilityId] = useState(defaultFacility ?? facilities[0]?.id ?? "");
  const [providerId, setProviderId] = useState("");
  const [date, setDate] = useState(() => new Date(Date.now() + 3600_000).toISOString().slice(0, 10));
  const [time, setTime] = useState(() => {
    const d = new Date(Date.now() + 3600_000);
    return `${String(d.getHours()).padStart(2, "0")}:00`;
  });
  const [mode, setMode] = useState("VIDEO");
  const [minutes, setMinutes] = useState(20);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const atFacility = providers.filter(
    (p) => p.facilityIds.includes(null) || p.facilityIds.includes(facilityId),
  );

  async function search() {
    try {
      setHits(await api<PatientHit[]>("POST", "/patients/search", { query: q }));
    } catch (e) {
      setError(errMsg(e));
    }
  }
  async function book(e: React.FormEvent) {
    e.preventDefault();
    if (!patient) return setError("Choose a patient");
    try {
      await api("POST", "/appointments", {
        patientId: patient.id,
        providerUserId: providerId,
        facilityId,
        startsAt: new Date(`${date}T${time}`).toISOString(),
        minutes,
        mode,
        reason: reason || undefined,
      });
      onBooked();
    } catch (err) {
      setError(errMsg(err));
    }
  }
  return (
    <Modal title="Book a visit" onClose={onClose}>
      <ErrorNote error={error} />
      <form onSubmit={book}>
        <div className="field">
          <label>Patient</label>
          {patient ? (
            <div className="row between">
              <b>
                {patient.displayName} <span className="muted mono">{patient.mrn}</span>
              </b>
              <button type="button" className="btn sm" onClick={() => setPatient(null)}>
                Change
              </button>
            </div>
          ) : (
            <>
              <div className="row">
                <input
                  placeholder="Last name, first name or MRN"
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void search();
                    }
                  }}
                  style={{ flex: 1 }}
                />
                <button type="button" className="btn" onClick={search}>
                  Search
                </button>
              </div>
              {hits.length > 0 && (
                <div className="card flush" style={{ marginTop: 6, maxHeight: 160, overflowY: "auto" }}>
                  <table>
                    <tbody>
                      {hits
                        .filter((h) => !h.restricted)
                        .map((h) => (
                          <tr key={h.id} className="click" onClick={() => setPatient(h)}>
                            <td>{h.displayName}</td>
                            <td className="mono muted">{h.mrn}</td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </div>
        <div className="grid two" style={{ gap: 10 }}>
          <div className="field">
            <label>Facility</label>
            <select value={facilityId} onChange={(e) => setFacilityId(e.target.value)}>
              {facilities.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name} ({f.state})
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>Clinician</label>
            <select value={providerId} onChange={(e) => setProviderId(e.target.value)} required>
              <option value="">Choose…</option>
              {atFacility.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.displayName}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>Date</label>
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
          </div>
          <div className="field">
            <label>Time</label>
            <input type="time" value={time} onChange={(e) => setTime(e.target.value)} required />
          </div>
          <div className="field">
            <label>Visit type</label>
            <select value={mode} onChange={(e) => setMode(e.target.value)}>
              <option value="VIDEO">Video</option>
              <option value="AUDIO_ONLY">Audio only</option>
              <option value="IN_PERSON">In person</option>
            </select>
          </div>
          <div className="field">
            <label>Length</label>
            <select value={minutes} onChange={(e) => setMinutes(Number(e.target.value))}>
              {[10, 15, 20, 30, 45, 60].map((m) => (
                <option key={m} value={m}>
                  {m} minutes
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="field">
          <label>Reason for visit</label>
          <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} />
        </div>
        <p className="small muted">
          The clinician cannot be double-booked at any location, and back-to-back in-person visits at
          different sites need 30 minutes of travel time.
        </p>
        <button className="btn primary">Book visit</button>
      </form>
    </Modal>
  );
}

function Schedule() {
  const { ctx, roles } = useShell();
  const [day, setDay] = useState(() => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d;
  });
  const [mine, setMine] = useState(false);
  const [booking, setBooking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const to = new Date(day.getTime() + 86_400_000);
  const {
    data,
    reload,
    error: loadError,
  } = useApi<Appt[]>(
    `/appointments?from=${day.toISOString()}&to=${to.toISOString()}${mine ? "&mine=true" : ""}`,
    [day, mine],
  );
  const { data: providers } = useApi<Provider[]>("/providers");
  const { data: facilities } = useApi<Facility[]>("/facilities");
  const canBook = has(
    roles,
    "FRONT_DESK",
    "SCHEDULER",
    "PHYSICIAN",
    "NURSE_PRACTITIONER",
    "PHYSICIAN_ASSISTANT",
    "REGISTERED_NURSE",
    "MEDICAL_ASSISTANT",
    "BEHAVIORAL_HEALTH_CLINICIAN",
  );
  const pname = (id: string) => providers?.find((p) => p.id === id)?.displayName ?? "";
  const fname = (id: string) => facilities?.find((f) => f.id === id)?.name ?? "";
  async function setStatus(id: string, status: string) {
    try {
      await api("PATCH", `/appointments/${id}`, { status });
      await reload();
    } catch (e) {
      setError(errMsg(e));
    }
  }
  const shift = (n: number) => setDay(new Date(day.getTime() + n * 86_400_000));
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Schedule</h1>
          <p className="muted">{ctx.facilityId ? fname(ctx.facilityId) : "All facilities"}</p>
        </div>
        <div className="row">
          <button className="btn" onClick={() => shift(-1)}>
            ‹
          </button>
          <b style={{ minWidth: 150, textAlign: "center" }}>
            {day.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" })}
          </b>
          <button className="btn" onClick={() => shift(1)}>
            ›
          </button>
          <label className="check" style={{ margin: 0 }}>
            <input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} /> Only mine
          </label>
          {canBook && (
            <button className="btn primary" onClick={() => setBooking(true)}>
              Book visit
            </button>
          )}
        </div>
      </div>
      <ErrorNote error={error ?? loadError} />
      <div className="card flush">
        {data && data.length === 0 && <div className="empty">No visits on this day.</div>}
        {data && data.length > 0 && (
          <table>
            <thead>
              <tr>
                <th>Time</th>
                <th>Patient</th>
                <th>Clinician</th>
                <th>Where</th>
                <th>Type</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.map((a) => (
                <tr key={a.id}>
                  <td>
                    <b>{fmtTime(a.startsAt)}</b>–{fmtTime(a.endsAt)}
                  </td>
                  <td>
                    <a href={`/app/patient/?id=${a.patient.id}`}>{a.patient.displayName}</a>
                    <div className="small muted">{a.reason}</div>
                  </td>
                  <td>{pname(a.providerUserId)}</td>
                  <td className="small">{fname(a.facilityId)}</td>
                  <td>
                    <span className={`badge ${a.mode === "IN_PERSON" ? "grey" : ""}`}>
                      {MODE_LABEL[a.mode]}
                    </span>
                  </td>
                  <td>
                    <span
                      className={`badge ${a.status === "COMPLETED" ? "ok" : a.status === "CANCELLED" || a.status === "NO_SHOW" ? "bad" : a.status === "IN_PROGRESS" ? "warn" : "grey"}`}
                    >
                      {a.status.replace("_", " ").toLowerCase()}
                    </span>
                  </td>
                  <td style={{ textAlign: "right" }}>
                    <div className="row" style={{ justifyContent: "flex-end" }}>
                      {a.status === "BOOKED" && has(roles, "FRONT_DESK", "SCHEDULER") && (
                        <button className="btn sm" onClick={() => setStatus(a.id, "ARRIVED")}>
                          Check in
                        </button>
                      )}
                      {a.status === "BOOKED" && canBook && (
                        <button className="btn sm ghost" onClick={() => setStatus(a.id, "CANCELLED")}>
                          Cancel
                        </button>
                      )}
                      <StartVisitButton appt={a} />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {booking && providers && facilities && (
        <BookModal
          providers={providers}
          facilities={facilities}
          defaultFacility={ctx.facilityId}
          onClose={() => setBooking(false)}
          onBooked={() => {
            setBooking(false);
            void reload();
          }}
        />
      )}
    </>
  );
}

export default function Page() {
  return (
    <Shell active="schedule">
      <Schedule />
    </Shell>
  );
}
