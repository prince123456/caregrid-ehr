/**
 * Structured outpatient visit note: the sections a clinician documents (CC, HPI, ROS, history,
 * exam, assessment and plan), the catalogs the UI renders, visit templates, and a deterministic
 * rendering into S/O/A/P text. The rendered text is what gets hashed at signing and exported
 * (FHIR DocumentReference), so every section is covered by the signature.
 *
 * Browser-safe: no Node APIs. Imported by the API and the web app (`@caregrid/shared/clinical-note`).
 */
import { z } from "zod";

export const ROS_SYSTEMS = [
  { key: "constitutional", label: "Constitutional", negative: "No fever, chills, fatigue or weight change." },
  { key: "eyes", label: "Eyes", negative: "No vision change, eye pain or discharge." },
  { key: "ent", label: "ENT / Mouth", negative: "No sore throat, ear pain, congestion or hearing change." },
  {
    key: "cardiovascular",
    label: "Cardiovascular",
    negative: "No chest pain, palpitations or leg swelling.",
  },
  { key: "respiratory", label: "Respiratory", negative: "No cough, shortness of breath or wheezing." },
  {
    key: "gastrointestinal",
    label: "Gastrointestinal",
    negative: "No abdominal pain, nausea, vomiting, diarrhea or constipation.",
  },
  { key: "genitourinary", label: "Genitourinary", negative: "No dysuria, frequency or hematuria." },
  { key: "musculoskeletal", label: "Musculoskeletal", negative: "No joint pain, swelling or back pain." },
  { key: "skin", label: "Skin", negative: "No rash, itching or new lesions." },
  { key: "neurological", label: "Neurological", negative: "No headache, dizziness, weakness or numbness." },
  { key: "psychiatric", label: "Psychiatric", negative: "No depressed mood, anxiety or sleep problems." },
  { key: "endocrine", label: "Endocrine", negative: "No polyuria, polydipsia or heat/cold intolerance." },
  { key: "hematologic", label: "Heme / Lymph", negative: "No easy bruising, bleeding or swollen glands." },
  {
    key: "allergic",
    label: "Allergic / Immunologic",
    negative: "No seasonal allergies or frequent infections.",
  },
] as const;

export const EXAM_SYSTEMS = [
  {
    key: "general",
    label: "General",
    normal: "Well-appearing, in no acute distress. Alert and oriented x3.",
  },
  { key: "head", label: "Head / Face", normal: "Normocephalic, atraumatic." },
  { key: "eyes", label: "Eyes", normal: "PERRL, EOMI, conjunctivae clear." },
  {
    key: "ent",
    label: "ENT / Mouth",
    normal: "TMs clear bilaterally. Oropharynx without erythema or exudate. Moist mucous membranes.",
  },
  { key: "neck", label: "Neck", normal: "Supple, no lymphadenopathy or thyromegaly." },
  {
    key: "cardiovascular",
    label: "Cardiovascular",
    normal: "Regular rate and rhythm. No murmurs, rubs or gallops.",
  },
  {
    key: "respiratory",
    label: "Respiratory",
    normal: "Clear to auscultation bilaterally. No wheezes, rales or rhonchi. Normal effort.",
  },
  { key: "abdomen", label: "Abdomen", normal: "Soft, non-tender, non-distended. Normal bowel sounds." },
  {
    key: "musculoskeletal",
    label: "Musculoskeletal",
    normal: "Normal range of motion. No joint swelling or tenderness.",
  },
  {
    key: "extremities",
    label: "Extremities",
    normal: "No edema, cyanosis or clubbing. Distal pulses intact.",
  },
  { key: "skin", label: "Skin", normal: "Warm and dry. No rash or lesions." },
  {
    key: "neurological",
    label: "Neurological",
    normal: "CN II–XII grossly intact. Strength and sensation normal. Normal gait.",
  },
  {
    key: "psychiatric",
    label: "Psychiatric",
    normal: "Normal mood and affect. Judgment and insight intact.",
  },
] as const;

/** Elements of the History of Present Illness (OLDCARTS + context / associated symptoms). */
export const HPI_ELEMENTS = [
  { key: "onset", label: "Onset" },
  { key: "location", label: "Location" },
  { key: "duration", label: "Duration" },
  { key: "character", label: "Character / Quality" },
  { key: "severity", label: "Severity (0–10)" },
  { key: "timing", label: "Timing" },
  { key: "aggravating", label: "Aggravating factors" },
  { key: "relieving", label: "Relieving factors" },
  { key: "context", label: "Context" },
  { key: "associated", label: "Associated symptoms" },
] as const;

export type RosKey = (typeof ROS_SYSTEMS)[number]["key"];
export type ExamKey = (typeof EXAM_SYSTEMS)[number]["key"];
export type HpiKey = (typeof HPI_ELEMENTS)[number]["key"];

const text = (max = 4000) => z.string().max(max).default("");
const RosEntry = z.object({ status: z.enum(["neg", "pos", "nr"]).default("nr"), note: text(500) });
const ExamEntry = z.object({ status: z.enum(["normal", "abnormal", "nr"]).default("nr"), note: text(1000) });

export const NoteSectionsSchema = z.object({
  cc: text(300),
  hpi: z
    .object({
      narrative: text(),
      onset: text(300),
      location: text(300),
      duration: text(300),
      character: text(300),
      severity: text(300),
      timing: text(300),
      aggravating: text(300),
      relieving: text(300),
      context: text(300),
      associated: text(300),
    })
    .prefault({}),
  ros: z.record(z.string(), RosEntry).default({}),
  pmh: text(),
  psh: text(),
  fh: text(),
  sh: z
    .object({
      tobacco: text(200),
      alcohol: text(200),
      drugs: text(200),
      occupation: text(200),
      notes: text(1000),
    })
    .prefault({}),
  medsReviewed: z.boolean().default(false),
  allergiesReviewed: z.boolean().default(false),
  exam: z.record(z.string(), ExamEntry).default({}),
  examNotes: text(),
  assessment: text(),
  plan: z
    .object({
      narrative: text(),
      orders: text(2000),
      medications: text(2000),
      education: text(2000),
      followUp: text(500),
    })
    .prefault({}),
});
export type NoteSections = z.infer<typeof NoteSectionsSchema>;

export function emptySections(): NoteSections {
  return NoteSectionsSchema.parse({});
}

/** One line per vital sign, already formatted (e.g. "BP 128/82 mmHg"). */
export interface VitalLine {
  label: string;
  value: string;
}

const line = (label: string, value: string | undefined) =>
  value && value.trim() ? `${label}: ${value.trim()}` : "";
/** Trim and drop trailing punctuation so list items join cleanly with "; ". */
const clean = (t: string) => t.trim().replace(/[.;\s]+$/, "");
const join = (parts: string[], sep = "\n") => parts.filter((p) => p.trim()).join(sep);

/** Deterministic rendering of the structured sections into S/O/A/P text. */
export function renderSoap(
  s: NoteSections,
  vitals: VitalLine[] = [],
): { subjective: string; objective: string; assessment: string; plan: string } {
  const hpi: Record<HpiKey, string> = s.hpi;
  const hpiDetails = HPI_ELEMENTS.map((e) => line(e.label, hpi[e.key])).filter(Boolean);
  const rosPositive: string[] = [];
  const rosNegative: string[] = [];
  for (const sys of ROS_SYSTEMS) {
    const r = s.ros[sys.key];
    if (!r || r.status === "nr") continue;
    if (r.status === "pos") rosPositive.push(`${sys.label}: ${clean(r.note) || "positive"}`);
    else rosNegative.push(`${sys.label}: ${clean(r.note) || clean(sys.negative)}`);
  }
  const ros = join([
    rosPositive.length ? `Positive: ${rosPositive.join("; ")}.` : "",
    rosNegative.length ? `Negative: ${rosNegative.join("; ")}.` : "",
  ]);
  const social = join(
    [
      line("Tobacco", s.sh.tobacco),
      line("Alcohol", s.sh.alcohol),
      line("Drugs", s.sh.drugs),
      line("Occupation", s.sh.occupation),
      s.sh.notes,
    ],
    "; ",
  );
  const subjective = join(
    [
      line("Chief complaint", s.cc),
      s.hpi.narrative || hpiDetails.length ? `HPI: ${join([s.hpi.narrative, ...hpiDetails], "\n")}` : "",
      ros ? `ROS:\n${ros}` : "",
      line("Past medical history", s.pmh),
      line("Past surgical history", s.psh),
      line("Family history", s.fh),
      social ? `Social history: ${social}` : "",
      s.medsReviewed ? "Medications reviewed and reconciled." : "",
      s.allergiesReviewed ? "Allergies reviewed." : "",
    ],
    "\n\n",
  );
  const exam = EXAM_SYSTEMS.map((sys) => {
    const e = s.exam[sys.key];
    if (!e || e.status === "nr") return "";
    if (e.status === "normal") return `${sys.label}: ${e.note.trim() || sys.normal}`;
    return `${sys.label}: ${e.note.trim() || "abnormal"}`;
  }).filter(Boolean);
  const objective = join(
    [
      vitals.length ? `Vitals: ${vitals.map((v) => `${v.label} ${v.value}`).join(", ")}` : "",
      exam.length ? `Exam:\n${exam.join("\n")}` : "",
      s.examNotes,
    ],
    "\n\n",
  );
  const plan = join(
    [
      s.plan.narrative,
      line("Orders", s.plan.orders),
      line("Medications", s.plan.medications),
      line("Patient education", s.plan.education),
      line("Follow-up", s.plan.followUp),
    ],
    "\n",
  );
  return { subjective, objective, assessment: s.assessment.trim(), plan };
}

/** What a note still needs before it can be signed. Empty when complete. */
export function missingForSignature(s: NoteSections): string[] {
  const missing: string[] = [];
  if (!s.cc.trim()) missing.push("Chief complaint");
  if (!s.hpi.narrative.trim() && !HPI_ELEMENTS.some((e) => s.hpi[e.key].trim()))
    missing.push("History of present illness");
  if (!s.assessment.trim()) missing.push("Assessment");
  if (!s.plan.narrative.trim() && !s.plan.orders.trim() && !s.plan.medications.trim()) missing.push("Plan");
  return missing;
}

export interface VisitTemplate {
  key: string;
  label: string;
  description: string;
  apply: (s: NoteSections) => NoteSections;
}

const normalExam = (keys: readonly ExamKey[]) =>
  Object.fromEntries(keys.map((k) => [k, { status: "normal" as const, note: "" }]));
const negativeRos = (keys: readonly RosKey[]) =>
  Object.fromEntries(keys.map((k) => [k, { status: "neg" as const, note: "" }]));
const keep = <T extends string>(current: T, fallback: T): T => (current.trim() ? current : fallback);

/** Visit templates: prefill what is usually documented, never overwrite what is already written. */
export const VISIT_TEMPLATES: VisitTemplate[] = [
  {
    key: "general",
    label: "General adult visit",
    description: "Focused ROS and a standard adult exam.",
    apply: (s) => ({
      ...s,
      ros: {
        ...negativeRos([
          "constitutional",
          "cardiovascular",
          "respiratory",
          "gastrointestinal",
          "neurological",
        ]),
        ...s.ros,
      },
      exam: {
        ...normalExam(["general", "cardiovascular", "respiratory", "abdomen", "neurological", "psychiatric"]),
        ...s.exam,
      },
    }),
  },
  {
    key: "uri",
    label: "Acute respiratory infection",
    description: "URI / sore throat / cough work-up.",
    apply: (s) => ({
      ...s,
      cc: keep(s.cc, "Sore throat and cough"),
      ros: {
        ...negativeRos(["cardiovascular", "gastrointestinal", "skin", "neurological"]),
        constitutional: { status: "pos", note: "Subjective fever, fatigue." },
        ent: { status: "pos", note: "Sore throat, nasal congestion." },
        respiratory: { status: "pos", note: "Dry cough. No shortness of breath." },
        ...s.ros,
      },
      exam: {
        ...normalExam(["general", "eyes", "ent", "neck", "cardiovascular", "respiratory", "skin"]),
        ...s.exam,
      },
      plan: {
        ...s.plan,
        education: keep(
          s.plan.education,
          "Rest, fluids, honey for cough. Return if shortness of breath, fever over 3 days or worsening.",
        ),
        followUp: keep(s.plan.followUp, "As needed if not improving in 7–10 days."),
      },
    }),
  },
  {
    key: "htn",
    label: "Hypertension follow-up",
    description: "Chronic care visit for blood pressure.",
    apply: (s) => ({
      ...s,
      cc: keep(s.cc, "Blood pressure follow-up"),
      ros: {
        ...negativeRos([
          "constitutional",
          "eyes",
          "cardiovascular",
          "respiratory",
          "neurological",
          "genitourinary",
        ]),
        ...s.ros,
      },
      exam: {
        ...normalExam([
          "general",
          "eyes",
          "neck",
          "cardiovascular",
          "respiratory",
          "extremities",
          "neurological",
        ]),
        ...s.exam,
      },
      plan: {
        ...s.plan,
        orders: keep(s.plan.orders, "BMP, lipid panel, urine microalbumin."),
        education: keep(s.plan.education, "Low-sodium diet, regular exercise, home BP log twice daily."),
        followUp: keep(s.plan.followUp, "3 months, sooner if home BP over 160/100."),
      },
    }),
  },
  {
    key: "wellness",
    label: "Annual wellness",
    description: "Complete ROS and full exam with preventive plan.",
    apply: (s) => ({
      ...s,
      cc: keep(s.cc, "Annual physical"),
      ros: { ...negativeRos(ROS_SYSTEMS.map((r) => r.key)), ...s.ros },
      exam: { ...normalExam(EXAM_SYSTEMS.map((e) => e.key)), ...s.exam },
      plan: {
        ...s.plan,
        orders: keep(s.plan.orders, "CBC, CMP, lipid panel, HbA1c. Age-appropriate cancer screening."),
        education: keep(s.plan.education, "Diet, exercise, sleep, seat belts, sunscreen. Vaccines reviewed."),
        followUp: keep(s.plan.followUp, "1 year."),
      },
    }),
  },
  {
    key: "telehealth",
    label: "Telehealth (limited exam)",
    description: "Exam limited to what is observable on video.",
    apply: (s) => ({
      ...s,
      exam: {
        general: {
          status: "normal",
          note: "Well-appearing on video, in no acute distress, speaking in full sentences.",
        },
        psychiatric: { status: "normal", note: "" },
        skin: { status: "normal", note: "No visible rash on video." },
        ...s.exam,
      },
      examNotes: keep(s.examNotes, "Exam limited by telehealth modality."),
    }),
  },
];

export const VISIT_TYPES = [
  { key: "NEW_PATIENT", label: "New patient" },
  { key: "FOLLOW_UP", label: "Follow-up" },
  { key: "ACUTE", label: "Acute / sick visit" },
  { key: "ANNUAL", label: "Annual wellness" },
  { key: "TELEHEALTH", label: "Telehealth" },
] as const;

/** Vital signs captured at rooming, with LOINC codes for FHIR Observation. */
export const VITAL_SIGNS = [
  { key: "systolic", loinc: "8480-6", label: "Systolic BP", unit: "mm[Hg]", min: 50, max: 260 },
  { key: "diastolic", loinc: "8462-4", label: "Diastolic BP", unit: "mm[Hg]", min: 30, max: 160 },
  { key: "heartRate", loinc: "8867-4", label: "Heart rate", unit: "/min", min: 20, max: 250 },
  { key: "respRate", loinc: "9279-1", label: "Respiratory rate", unit: "/min", min: 4, max: 80 },
  { key: "temperature", loinc: "8310-5", label: "Temperature", unit: "[degF]", min: 90, max: 110 },
  { key: "spo2", loinc: "59408-5", label: "SpO2", unit: "%", min: 50, max: 100 },
  { key: "height", loinc: "8302-2", label: "Height", unit: "[in_i]", min: 10, max: 100 },
  { key: "weight", loinc: "29463-7", label: "Weight", unit: "[lb_av]", min: 1, max: 900 },
  { key: "pain", loinc: "72514-3", label: "Pain (0–10)", unit: "{score}", min: 0, max: 10 },
] as const;
export type VitalKey = (typeof VITAL_SIGNS)[number]["key"];

/** BMI from inches and pounds, one decimal. */
export function bmi(heightIn?: number | null, weightLb?: number | null): number | null {
  if (!heightIn || !weightLb) return null;
  return Math.round(((703 * weightLb) / (heightIn * heightIn)) * 10) / 10;
}

/** Format the latest vitals into lines for the Objective section. */
export function vitalLines(latest: Partial<Record<VitalKey, number>>): VitalLine[] {
  const out: VitalLine[] = [];
  if (latest.systolic && latest.diastolic)
    out.push({ label: "BP", value: `${latest.systolic}/${latest.diastolic} mmHg` });
  if (latest.heartRate) out.push({ label: "HR", value: `${latest.heartRate} bpm` });
  if (latest.respRate) out.push({ label: "RR", value: `${latest.respRate}/min` });
  if (latest.temperature) out.push({ label: "Temp", value: `${latest.temperature} °F` });
  if (latest.spo2) out.push({ label: "SpO2", value: `${latest.spo2}%` });
  if (latest.height) out.push({ label: "Ht", value: `${latest.height} in` });
  if (latest.weight) out.push({ label: "Wt", value: `${latest.weight} lb` });
  const b = bmi(latest.height, latest.weight);
  if (b) out.push({ label: "BMI", value: String(b) });
  if (latest.pain !== undefined && latest.pain !== null)
    out.push({ label: "Pain", value: `${latest.pain}/10` });
  return out;
}

/** Frequently used outpatient ICD-10-CM codes for quick picking (any valid code can still be typed). */
export const COMMON_ICD10 = [
  { code: "J06.9", display: "Acute upper respiratory infection, unspecified" },
  { code: "J02.9", display: "Acute pharyngitis, unspecified" },
  { code: "J02.0", display: "Streptococcal pharyngitis" },
  { code: "J20.9", display: "Acute bronchitis, unspecified" },
  { code: "J01.90", display: "Acute sinusitis, unspecified" },
  { code: "U07.1", display: "COVID-19" },
  { code: "J10.1", display: "Influenza with other respiratory manifestations" },
  { code: "H66.90", display: "Otitis media, unspecified, unspecified ear" },
  { code: "N39.0", display: "Urinary tract infection, site not specified" },
  { code: "I10", display: "Essential (primary) hypertension" },
  { code: "E11.9", display: "Type 2 diabetes mellitus without complications" },
  { code: "E78.5", display: "Hyperlipidemia, unspecified" },
  { code: "E66.9", display: "Obesity, unspecified" },
  { code: "E03.9", display: "Hypothyroidism, unspecified" },
  { code: "J45.909", display: "Unspecified asthma, uncomplicated" },
  { code: "K21.9", display: "Gastro-esophageal reflux disease without esophagitis" },
  { code: "M54.50", display: "Low back pain, unspecified" },
  { code: "R51.9", display: "Headache, unspecified" },
  { code: "G43.909", display: "Migraine, unspecified, not intractable" },
  { code: "F41.1", display: "Generalized anxiety disorder" },
  { code: "F32.A", display: "Depression, unspecified" },
  { code: "L30.9", display: "Dermatitis, unspecified" },
  { code: "R10.9", display: "Unspecified abdominal pain" },
  { code: "R05.9", display: "Cough, unspecified" },
  { code: "Z00.00", display: "Encounter for general adult medical examination without abnormal findings" },
  { code: "Z00.01", display: "Encounter for general adult medical examination with abnormal findings" },
  { code: "Z23", display: "Encounter for immunization" },
] as const;
