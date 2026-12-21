import { describe, expect, it } from "vitest";
import { FlagSet, type FlagDefinition, type FlagOverride } from "../src/index.js";

const defs: FlagDefinition[] = [
  { key: "telehealth", parentKey: null, defaultOn: true, killed: false },
  { key: "telehealth.video", parentKey: "telehealth", defaultOn: true, killed: false },
  { key: "ai.consent_autofill", parentKey: "telehealth", defaultOn: false, killed: false },
  { key: "beta", parentKey: null, defaultOn: false, killed: true },
];
const ORG = "org-1";
const CHEYENNE = "fac-cheyenne";
const DENVER = "fac-denver";

describe("FlagSet", () => {
  it("falls back to the default", () => {
    expect(new FlagSet(defs, []).evaluate("telehealth.video", {})).toEqual({
      key: "telehealth.video",
      enabled: true,
      source: "DEFAULT",
    });
  });

  it("unknown flags are off", () => {
    expect(new FlagSet(defs, []).evaluate("nope", {}).enabled).toBe(false);
  });

  it("kill switch beats everything", () => {
    const f = new FlagSet(defs, [{ flagKey: "beta", scope: "USER", scopeId: "u", enabled: true }]);
    expect(f.evaluate("beta", { userId: "u" })).toMatchObject({ enabled: false, source: "KILLED" });
  });

  it("most specific scope wins: USER > ROLE > FACILITY > ORGANIZATION > PLATFORM", () => {
    const o: FlagOverride[] = [
      { flagKey: "ai.consent_autofill", scope: "PLATFORM", scopeId: null, enabled: true },
      { flagKey: "ai.consent_autofill", scope: "ORGANIZATION", scopeId: ORG, enabled: true },
      { flagKey: "ai.consent_autofill", scope: "FACILITY", scopeId: CHEYENNE, enabled: false },
      { flagKey: "ai.consent_autofill", scope: "USER", scopeId: "dr-x", enabled: true },
    ];
    const f = new FlagSet(defs, o);
    // Seed scenario 13: disabled for Cheyenne only.
    expect(f.evaluate("ai.consent_autofill", { organizationId: ORG, facilityId: CHEYENNE })).toMatchObject({
      enabled: false,
      source: "FACILITY",
    });
    expect(f.evaluate("ai.consent_autofill", { organizationId: ORG, facilityId: DENVER })).toMatchObject({
      enabled: true,
      source: "ORGANIZATION",
    });
    expect(f.evaluate("ai.consent_autofill", { organizationId: "other" })).toMatchObject({
      enabled: true,
      source: "PLATFORM",
    });
    expect(
      f.evaluate("ai.consent_autofill", { organizationId: ORG, facilityId: CHEYENNE, userId: "dr-x" }),
    ).toMatchObject({ enabled: true, source: "USER" });
  });

  it("any matching role override that is off wins", () => {
    const f = new FlagSet(defs, [
      { flagKey: "telehealth.video", scope: "ROLE", scopeId: "PHYSICIAN", enabled: true },
      { flagKey: "telehealth.video", scope: "ROLE", scopeId: "FRONT_DESK", enabled: false },
    ]);
    expect(f.evaluate("telehealth.video", { roles: ["PHYSICIAN", "FRONT_DESK"] }).enabled).toBe(false);
    expect(f.evaluate("telehealth.video", { roles: ["PHYSICIAN"] }).enabled).toBe(true);
  });

  it("turning off a parent turns off its children", () => {
    const f = new FlagSet(defs, [
      { flagKey: "telehealth", scope: "ORGANIZATION", scopeId: ORG, enabled: false },
    ]);
    expect(f.evaluate("telehealth.video", { organizationId: ORG })).toMatchObject({
      enabled: false,
      source: "PARENT_OFF",
    });
    expect(f.descendants("telehealth").sort()).toEqual(["ai.consent_autofill", "telehealth.video"]);
    expect(Object.keys(f.evaluateAll({}))).toHaveLength(4);
  });

  it("tolerates a cyclic definition without looping", () => {
    const f = new FlagSet(
      [
        { key: "a", parentKey: "b", defaultOn: true, killed: false },
        { key: "b", parentKey: "a", defaultOn: true, killed: false },
      ],
      [],
    );
    expect(f.evaluate("a", {}).enabled).toBe(true);
  });
});
