"use client";

import { Shell, useShell } from "@/components/Shell";
import { has, CLINICIAN, fmtTime, MODE_LABEL } from "@/lib/api";
import { useApi } from "@/lib/hooks";
import { StartVisitButton } from "@/components/StartVisit";

interface Appt {
  id: string;
  startsAt: string;
  mode: string;
  status: string;
  reason: string | null;
  patient: { id: string; displayName: string; mrn: string };
  encounter: { id: string } | null;
}

function ClinicianHome() {
  const { me } = useShell();
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const to = new Date(today.getTime() + 86_400_000 * 2);
  const { data, error } = useApi<Appt[]>(
    `/appointments?mine=true&from=${today.toISOString()}&to=${to.toISOString()}`,
  );
  return (
    <div className="grid two">
      <div className="card flush">
        <div className="card-head">
          <h2>My visits today and tomorrow</h2>
          <a className="btn sm" href="/app/schedule/">
            Full schedule
          </a>
        </div>
        {error && (
          <div className="alert bad" style={{ margin: 12 }}>
            {error}
          </div>
        )}
        {data && data.length === 0 && <div className="empty">No visits booked.</div>}
        {data && data.length > 0 && (
          <table>
            <tbody>
              {data.map((a) => (
                <tr key={a.id}>
                  <td style={{ width: 90 }}>
                    <b>{fmtTime(a.startsAt)}</b>
                    <div className="small muted">
                      {new Date(a.startsAt).toDateString() === new Date().toDateString()
                        ? "Today"
                        : "Tomorrow"}
                    </div>
                  </td>
                  <td>
                    <a href={`/app/patient/?id=${a.patient.id}`}>{a.patient.displayName}</a>
                    <div className="small muted">{a.reason}</div>
                  </td>
                  <td>
                    <span className={`badge ${a.mode === "IN_PERSON" ? "grey" : ""}`}>
                      {MODE_LABEL[a.mode]}
                    </span>
                  </td>
                  <td style={{ textAlign: "right" }}>
                    <StartVisitButton appt={a} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <div className="stack">
        <div className="card">
          <h2>Welcome, {me.user.displayName}</h2>
          <p className="muted">
            Start a visit from your schedule. For video and audio visits you get a patient link to send; the
            patient confirms their date of birth, location and consent, then waits until you admit them.
          </p>
          <p className="muted">
            In the visit, turn on live transcript (with the patient&apos;s consent) and press <b>AI draft</b>{" "}
            to get a SOAP note. Review, edit and sign it; signed notes are locked and corrections go in
            addenda.
          </p>
        </div>
        <div className="card">
          <h3>Try these</h3>
          <ul className="small" style={{ paddingLeft: 18, margin: 0, lineHeight: 1.8 }}>
            <li>
              Start the next <b>Video</b> visit and open the patient link in another browser or on your phone.
            </li>
            <li>
              Check in as the patient from <b>TX</b>: the licensure check blocks the visit.
            </li>
            <li>
              Add diagnosis <span className="mono">U07.1</span> (COVID-19): an eCR report is generated.
            </li>
            <li>
              Open <a href="/app/interop/">FHIR API</a> to see the chart as US Core resources.
            </li>
          </ul>
        </div>
      </div>
    </div>
  );
}

function FrontDeskHome() {
  return (
    <div className="grid two">
      <div className="card">
        <h2>Front desk</h2>
        <p className="muted">
          Register patients, book visits and check patients in. Clinical notes are hidden from this role
          (minimum necessary).
        </p>
        <div className="row">
          <a className="btn primary" href="/app/schedule/">
            Open schedule
          </a>
          <a className="btn" href="/app/patients/">
            Find or register a patient
          </a>
        </div>
      </div>
    </div>
  );
}

function AdminHome({ platform }: { platform: boolean }) {
  const { data } = useApi<{ organizations: number; facilities: number; users: number; baaMissing: number }>(
    platform ? "/admin/platform/summary" : null,
  );
  return (
    <div className="stack">
      {platform && data && (
        <div className="grid three">
          <div className="card">
            <h3>Organizations</h3>
            <div className="stat">{data.organizations}</div>
          </div>
          <div className="card">
            <h3>Facilities</h3>
            <div className="stat">{data.facilities}</div>
          </div>
          <div className="card">
            <h3>Users</h3>
            <div className="stat">{data.users}</div>
          </div>
          <div className="card">
            <h3>Missing BAA</h3>
            <div className="stat" style={{ color: data.baaMissing ? "var(--bad)" : undefined }}>
              {data.baaMissing}
            </div>
          </div>
        </div>
      )}
      <div className="card">
        <h2>{platform ? "Super Admin console" : "Organization admin"}</h2>
        <p className="muted">
          {platform
            ? "Onboard organizations, control feature flags for every tenant (with a kill switch), and verify the audit chain. Patient records stay closed to Super Admin unless break-the-glass is used, which alerts compliance."
            : "Manage staff accounts and roles, and turn features on or off for the organization or a single facility."}
        </p>
        <div className="row">
          <a className="btn primary" href="/app/admin/">
            Open admin
          </a>
          {platform && (
            <a className="btn" href="/app/compliance/">
              Audit trail
            </a>
          )}
        </div>
      </div>
    </div>
  );
}

function Home() {
  const { roles, ctx } = useShell();
  return (
    <>
      <div className="page-head">
        <div>
          <h1>{ctx.organizationName}</h1>
          <p className="muted">
            {new Date().toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" })}
          </p>
        </div>
      </div>
      {has(roles, ...CLINICIAN) && <ClinicianHome />}
      {has(roles, "FRONT_DESK", "SCHEDULER") && <FrontDeskHome />}
      {has(roles, "ORG_ADMIN", "FACILITY_ADMIN", "SUPER_ADMIN") && (
        <AdminHome platform={roles.includes("SUPER_ADMIN")} />
      )}
      {has(roles, "COMPLIANCE_OFFICER") && (
        <div className="card">
          <h2>Compliance</h2>
          <p className="muted">
            Review the tamper-evident audit trail, break-the-glass and VIP access alerts, and eCR reports sent
            to public health.
          </p>
          <a className="btn primary" href="/app/compliance/">
            Open audit &amp; eCR
          </a>
        </div>
      )}
      {roles.length === 0 && (
        <div className="card">
          You have no role in this context. Pick another organization or facility at the top.
        </div>
      )}
    </>
  );
}

export default function Page() {
  return (
    <Shell active="home">
      <Home />
    </Shell>
  );
}
