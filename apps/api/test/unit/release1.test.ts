import { describe, expect, it } from "vitest";
import { contentHash, editedPercent } from "../../src/clinical/note-metrics.js";
import { mockDraft } from "../../src/ai/scribe.service.js";

describe("note metrics", () => {
  const a = {
    subjective: "cough for three days",
    objective: "afebrile",
    assessment: "viral URI",
    plan: "rest and fluids",
  };
  it("is 0% when the clinician signs the draft unchanged and grows with edits", () => {
    expect(editedPercent(a, a)).toBe(0);
    expect(
      editedPercent(a, { ...a, plan: "start amoxicillin 500 mg three times daily for ten days" }),
    ).toBeGreaterThan(30);
    expect(
      editedPercent(
        { subjective: "", objective: "", assessment: "", plan: "" },
        { subjective: "", objective: "", assessment: "", plan: "" },
      ),
    ).toBe(0);
  });
  it("hashes the signed content deterministically", () => {
    expect(contentHash(a)).toBe(contentHash({ ...a }));
    expect(contentHash(a)).not.toBe(contentHash({ ...a, plan: "x" }));
  });
});

describe("mock scribe", () => {
  it("drafts only from what was said and suggests codes", () => {
    const d = mockDraft({
      transcript: [
        { speaker: "patient", text: "I have a sore throat and fever for 2 days" },
        { speaker: "clinician", text: "Let's do a strep test." },
      ],
      vitals: [{ display: "Temp", value: "38.2 Cel" }],
    });
    expect(d.subjective).toContain("sore throat");
    expect(d.objective).toContain("38.2");
    expect(d.suggestedIcd10.map((c) => c.code)).toEqual(expect.arrayContaining(["J02.9", "R50.9"]));
    const empty = mockDraft({ transcript: [] });
    expect(empty.assessment).toBe("Not discussed.");
  });
});
