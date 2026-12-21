import { describe, expect, it } from "vitest";
import { findScheduleConflict, telehealthBilling, type Slot } from "../src/scheduling.js";

const at = (h: number, m = 0) => new Date(Date.UTC(2026, 11, 21, h, m));
const slot = (
  h1: number,
  m1: number,
  h2: number,
  m2: number,
  facilityId: string,
  mode: Slot["mode"] = "IN_PERSON",
  id?: string,
): Slot => ({ startsAt: at(h1, m1), endsAt: at(h2, m2), facilityId, mode, id });

describe("findScheduleConflict", () => {
  const denver9 = slot(9, 0, 9, 30, "denver");
  it("rejects overlap anywhere, including telehealth", () => {
    expect(findScheduleConflict(slot(9, 15, 9, 45, "cheyenne", "VIDEO"), [denver9], 30)?.reason).toBe(
      "OVERLAP",
    );
  });
  it("needs a travel buffer between different in-person facilities", () => {
    const c = findScheduleConflict(slot(9, 45, 10, 15, "cheyenne"), [denver9], 30);
    expect(c).toMatchObject({ reason: "TRAVEL_BUFFER", gapMinutes: 15, requiredMinutes: 30 });
    expect(findScheduleConflict(slot(8, 40, 8, 50, "cheyenne"), [denver9], 30)?.reason).toBe("TRAVEL_BUFFER");
    expect(findScheduleConflict(slot(10, 0, 10, 30, "cheyenne"), [denver9], 30)).toBeNull();
  });
  it("needs no buffer at the same facility or for telehealth", () => {
    expect(findScheduleConflict(slot(9, 30, 10, 0, "denver"), [denver9], 30)).toBeNull();
    expect(findScheduleConflict(slot(9, 30, 10, 0, "virtual", "VIDEO"), [denver9], 30)).toBeNull();
    expect(
      findScheduleConflict(slot(9, 30, 10, 0, "cheyenne"), [slot(9, 0, 9, 30, "virtual", "AUDIO_ONLY")], 30),
    ).toBeNull();
  });
  it("supports a per-facility-pair buffer table and ignores the slot being moved", () => {
    const table = (a: string, b: string) => ([a, b].sort().join("|") === "boulder|denver" ? 45 : 30);
    expect(findScheduleConflict(slot(10, 0, 10, 30, "boulder"), [denver9], table)?.requiredMinutes).toBe(45);
    expect(
      findScheduleConflict(slot(9, 0, 9, 30, "denver", "IN_PERSON", "a1"), [{ ...denver9, id: "a1" }], 30),
    ).toBeNull();
  });
  it("rejects zero-length slots", () => {
    expect(() => findScheduleConflict(slot(9, 0, 9, 0, "denver"), [], 30)).toThrow();
  });
});

describe("telehealthBilling", () => {
  it("applies POS and modifiers", () => {
    expect(telehealthBilling("VIDEO")).toEqual({ placeOfService: "10", modifier: "95" });
    expect(telehealthBilling("AUDIO_ONLY", false)).toEqual({ placeOfService: "02", modifier: "93" });
    expect(telehealthBilling("IN_PERSON")).toBeNull();
  });
});
