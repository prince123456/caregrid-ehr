"use client";

export interface AllergyRow {
  id: string;
  substance: string;
  reaction: string | null;
  severity: string;
  status: string;
}

/** Age in whole years from an ISO date of birth (date-only, read as UTC). */
export function age(dob: string) {
  const d = new Date(dob);
  const n = new Date();
  return (
    n.getFullYear() -
    d.getUTCFullYear() -
    (n < new Date(n.getFullYear(), d.getUTCMonth(), d.getUTCDate()) ? 1 : 0)
  );
}

/** Red allergy chips for patient banners; green NKDA chip; warning when nothing is recorded. */
export function AllergyChips({ allergies }: { allergies: AllergyRow[] }) {
  const active = allergies.filter((a) => a.status === "active");
  if (active.length === 0) return <span className="alert-chip">Allergies not recorded</span>;
  return (
    <>
      {active.map((a) =>
        a.substance === "No known drug allergies" ? (
          <span key={a.id} className="alert-chip nka">
            NKDA
          </span>
        ) : (
          <span key={a.id} className="alert-chip" title={a.reaction ?? undefined}>
            {a.substance}
            {a.reaction ? ` (${a.reaction})` : ""}
          </span>
        ),
      )}
    </>
  );
}
