import { describe, expect, it } from "vitest";
import {
  NoteSectionsSchema,
  VISIT_TEMPLATES,
  bmi,
  emptySections,
  missingForSignature,
  renderSoap,
  vitalLines,
} from "../src/clinical-note.js";

const complete = () => {
  const s = emptySections();
  s.cc = "Sore throat";
  s.hpi.onset = "3 days ago";
  s.assessment = "Viral pharyngitis";
  s.plan.narrative = "Supportive care";
  return s;
};

describe("structured visit note", () => {
  it("fills defaults for partial input", () => {
    const s = NoteSectionsSchema.parse({ cc: "Cough", hpi: { onset: "Monday" } });
    expect(s.hpi.narrative).toBe("");
    expect(s.hpi.onset).toBe("Monday");
    expect(s.plan.followUp).toBe("");
    expect(s.ros).toEqual({});
  });

  it("lists what is missing before signing", () => {
    expect(missingForSignature(emptySections())).toEqual([
      "Chief complaint",
      "History of present illness",
      "Assessment",
      "Plan",
    ]);
    expect(missingForSignature(complete())).toEqual([]);
    const ordersOnly = complete();
    ordersOnly.plan.narrative = "";
    ordersOnly.plan.orders = "Rapid strep";
    expect(missingForSignature(ordersOnly)).toEqual([]);
  });

  it("renders ROS positives, negatives and skips systems not asked", () => {
    const s = complete();
    s.ros = {
      ent: { status: "pos", note: "Sore throat" },
      respiratory: { status: "neg", note: "" },
      skin: { status: "nr", note: "" },
    };
    const soap = renderSoap(s);
    expect(soap.subjective).toContain("Chief complaint: Sore throat");
    expect(soap.subjective).toContain("Onset: 3 days ago");
    expect(soap.subjective).toContain("Positive: ENT / Mouth: Sore throat");
    expect(soap.subjective).toContain("Respiratory: No cough");
    expect(soap.subjective).not.toContain("Skin");
  });

  it("renders vitals and exam into the objective section", () => {
    const s = complete();
    s.exam = {
      general: { status: "normal", note: "" },
      ent: { status: "abnormal", note: "Tonsillar exudate" },
    };
    const soap = renderSoap(
      s,
      vitalLines({ systolic: 128, diastolic: 82, height: 70, weight: 170, temperature: 100.9 }),
    );
    expect(soap.objective).toContain("BP 128/82 mmHg");
    expect(soap.objective).toContain("BMI 24.4");
    expect(soap.objective).toContain("Temp 100.9 °F");
    expect(soap.objective).toContain("General: Well-appearing");
    expect(soap.objective).toContain("ENT / Mouth: Tonsillar exudate");
    expect(soap.plan).toBe("Supportive care");
  });

  it("templates fill blanks and never overwrite", () => {
    const s = complete();
    s.exam = { ent: { status: "abnormal", note: "Exudate" } };
    const uri = VISIT_TEMPLATES.find((t) => t.key === "uri")!.apply(s);
    expect(uri.cc).toBe("Sore throat");
    expect(uri.exam.ent).toEqual({ status: "abnormal", note: "Exudate" });
    expect(uri.exam.respiratory?.status).toBe("normal");
    expect(uri.plan.education).not.toBe("");
    expect(uri.plan.narrative).toBe("Supportive care");
    const wellness = VISIT_TEMPLATES.find((t) => t.key === "wellness")!.apply(emptySections());
    expect(Object.keys(wellness.ros)).toHaveLength(14);
    expect(wellness.cc).toBe("Annual physical");
  });

  it("computes BMI only with both values", () => {
    expect(bmi(70, 170)).toBe(24.4);
    expect(bmi(null, 170)).toBeNull();
  });
});
