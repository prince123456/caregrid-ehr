/**
 * Multi-location schedule conflict rules (spec §2):
 *  - a provider cannot be double-booked anywhere;
 *  - consecutive in-person visits at different facilities need a travel buffer;
 *  - telehealth visits can sit next to anything without a buffer.
 */
export type SlotMode = "IN_PERSON" | "VIDEO" | "AUDIO_ONLY";

export interface Slot {
  startsAt: Date;
  endsAt: Date;
  facilityId: string;
  mode: SlotMode;
  id?: string;
}

export type ConflictReason = "OVERLAP" | "TRAVEL_BUFFER";

export interface Conflict {
  reason: ConflictReason;
  with: Slot;
  /** For TRAVEL_BUFFER: minutes between the visits vs minutes required. */
  gapMinutes?: number;
  requiredMinutes?: number;
}

export function findScheduleConflict(
  proposed: Slot,
  existing: readonly Slot[],
  travelBufferMinutes: number | ((from: string, to: string) => number),
): Conflict | null {
  if (proposed.endsAt <= proposed.startsAt) throw new Error("Slot must end after it starts");
  for (const other of existing) {
    if (other.id && other.id === proposed.id) continue;
    if (proposed.startsAt < other.endsAt && proposed.endsAt > other.startsAt)
      return { reason: "OVERLAP", with: other };
  }
  if (proposed.mode !== "IN_PERSON") return null;
  for (const other of existing) {
    if (other.id && other.id === proposed.id) continue;
    if (other.mode !== "IN_PERSON" || other.facilityId === proposed.facilityId) continue;
    const required =
      typeof travelBufferMinutes === "function"
        ? travelBufferMinutes(other.facilityId, proposed.facilityId)
        : travelBufferMinutes;
    const gapMs =
      proposed.startsAt >= other.endsAt
        ? proposed.startsAt.getTime() - other.endsAt.getTime()
        : other.startsAt.getTime() - proposed.endsAt.getTime();
    const gap = gapMs / 60_000;
    if (gap < required)
      return { reason: "TRAVEL_BUFFER", with: other, gapMinutes: Math.round(gap), requiredMinutes: required };
  }
  return null;
}

/** Telehealth billing rule: POS 10 (patient home) / 02 (other), modifier 95 video / 93 audio-only. */
export function telehealthBilling(
  mode: SlotMode,
  patientAtHome = true,
): { placeOfService: string; modifier: string } | null {
  if (mode === "IN_PERSON") return null;
  return { placeOfService: patientAtHome ? "10" : "02", modifier: mode === "AUDIO_ONLY" ? "93" : "95" };
}
