"use client";

import { useState } from "react";
import { api } from "@/lib/api";
import { errMsg } from "@/lib/hooks";
import { useShell } from "./Shell";
import { has, CLINICIAN } from "@/lib/api";

export function StartVisitButton({
  appt,
}: {
  appt: { id: string; status: string; encounter: { id: string } | null };
}) {
  const { roles } = useShell();
  const [busy, setBusy] = useState(false);
  if (!has(roles, ...CLINICIAN)) return null;
  if (appt.encounter)
    return (
      <a className="btn sm" href={`/app/encounter/?id=${appt.encounter.id}`}>
        Open visit
      </a>
    );
  if (["CANCELLED", "NO_SHOW", "COMPLETED"].includes(appt.status))
    return <span className="badge grey">{appt.status.toLowerCase().replace("_", " ")}</span>;
  return (
    <button
      className="btn primary sm"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          const r = await api<{ id: string; telehealth?: { token: string } | null }>("POST", "/encounters", {
            appointmentId: appt.id,
          });
          // The one-time patient link token is handed to the visit page in memory (never in the URL).
          if (r.telehealth) sessionStorage.setItem(`caregrid.link.${r.id}`, r.telehealth.token);
          window.location.href = `/app/encounter/?id=${r.id}`;
        } catch (e) {
          alert(errMsg(e));
          setBusy(false);
        }
      }}
    >
      {busy ? "Starting…" : "Start visit"}
    </button>
  );
}
