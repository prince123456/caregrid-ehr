import { Inject, Injectable } from "@nestjs/common";
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { createLogger } from "@caregrid/shared";
import { APP_CONFIG, type AppConfig } from "../config/config.js";

const log = createLogger({ name: "ai-scribe" });

export const SoapDraft = z.object({
  subjective: z.string(),
  objective: z.string(),
  assessment: z.string(),
  plan: z.string(),
  suggestedIcd10: z.array(z.object({ code: z.string(), display: z.string() })),
});
export type SoapDraft = z.infer<typeof SoapDraft>;

export interface ScribeInput {
  transcript: Array<{ speaker: string; text: string }>;
  chiefComplaint?: string | null;
  vitals?: Array<{ display: string; value: string }>;
}

export interface ScribeResult {
  draft: SoapDraft;
  model: string;
}

const SYSTEM = `You are a clinical documentation assistant drafting a SOAP note for a licensed clinician to review.
Write only what the transcript and vitals support; never invent findings, doses or history.
Where information is missing, write "Not discussed." Use plain clinical language.
suggestedIcd10 lists at most 3 ICD-10-CM codes the clinician may consider; leave it empty if unclear.
The clinician edits and signs the note. Your draft is never final.`;

/**
 * Drafts a SOAP note from the visit transcript. The output is always stored as a DRAFT and needs a
 * clinician's signature (spec rule: AI output is never final without a human signature).
 *
 * Providers:
 *   mock       local heuristic, nothing leaves the server (default, used in the public demo)
 *   anthropic  Claude via the official SDK. Only use with real PHI once a BAA with Anthropic is signed.
 */
@Injectable()
export class ScribeService {
  private readonly client: Anthropic | null;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {
    this.client =
      config.AI_SCRIBE_PROVIDER === "anthropic" && config.ANTHROPIC_API_KEY
        ? new Anthropic({ apiKey: config.ANTHROPIC_API_KEY })
        : null;
  }

  get provider(): "mock" | "anthropic" {
    return this.client ? "anthropic" : "mock";
  }

  async draft(input: ScribeInput): Promise<ScribeResult> {
    if (!this.client) return { draft: mockDraft(input), model: "caregrid-mock-scribe-1" };
    const transcript = input.transcript.map((s) => `${s.speaker}: ${s.text}`).join("\n");
    const vitals = (input.vitals ?? []).map((v) => `${v.display}: ${v.value}`).join("\n") || "None recorded.";
    const response = await this.client.beta.messages.parse({
      model: this.config.AI_SCRIBE_MODEL,
      max_tokens: 8000,
      // Server-side fallback: if the primary model declines, the API retries on a suitable model.
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: SYSTEM,
      output_config: { effort: "medium", format: betaZodOutputFormat(SoapDraft) },
      messages: [
        {
          role: "user",
          content: `Chief complaint: ${input.chiefComplaint ?? "Not stated"}\n\nVitals:\n${vitals}\n\nTranscript:\n${transcript}`,
        },
      ],
    });
    if (response.stop_reason === "refusal" || !response.parsed_output) {
      // Never log content (PHI). Fall back to the local draft so the clinician is not blocked.
      log.warn({ stopReason: response.stop_reason }, "AI scribe returned no draft; using local heuristic");
      return { draft: mockDraft(input), model: "caregrid-mock-scribe-1" };
    }
    return { draft: response.parsed_output, model: response.model };
  }
}

const SYMPTOMS: Array<[RegExp, string, { code: string; display: string } | null]> = [
  [/\bcough/i, "cough", { code: "R05.9", display: "Cough, unspecified" }],
  [/\bfever|temperature/i, "fever", { code: "R50.9", display: "Fever, unspecified" }],
  [/sore throat/i, "sore throat", { code: "J02.9", display: "Acute pharyngitis, unspecified" }],
  [/headache/i, "headache", { code: "R51.9", display: "Headache, unspecified" }],
  [/rash/i, "rash", { code: "R21", display: "Rash and other nonspecific skin eruption" }],
  [
    /short(ness)? of breath|breathless/i,
    "shortness of breath",
    { code: "R06.02", display: "Shortness of breath" },
  ],
  [/anxi/i, "anxiety", { code: "F41.9", display: "Anxiety disorder, unspecified" }],
  [/back pain/i, "back pain", { code: "M54.50", display: "Low back pain, unspecified" }],
  [
    /blood pressure|hypertension/i,
    "blood pressure concerns",
    { code: "I10", display: "Essential (primary) hypertension" },
  ],
  [
    /sugar|diabet/i,
    "blood sugar concerns",
    { code: "E11.9", display: "Type 2 diabetes mellitus without complications" },
  ],
];

/** Deterministic draft built from keywords. Good enough to demo the review-and-sign workflow. */
export function mockDraft(input: ScribeInput): SoapDraft {
  const patientLines = input.transcript.filter((s) => /patient/i.test(s.speaker)).map((s) => s.text.trim());
  const clinicianLines = input.transcript
    .filter((s) => !/patient/i.test(s.speaker))
    .map((s) => s.text.trim());
  const all = input.transcript.map((s) => s.text).join(" ");
  const found = SYMPTOMS.filter(([re]) => re.test(all));
  const duration = /(\d+|a few|several|two|three)\s+(day|week|month)s?/i.exec(all)?.[0];
  const subjective =
    [
      input.chiefComplaint ? `Chief complaint: ${input.chiefComplaint}.` : null,
      found.length
        ? `Patient reports ${found.map((f) => f[1]).join(", ")}${duration ? ` for ${duration}` : ""}.`
        : null,
      patientLines.length ? `In the patient's words: "${patientLines.slice(0, 3).join(" ")}"` : null,
    ]
      .filter(Boolean)
      .join(" ") || "Not discussed.";
  const objective = input.vitals?.length
    ? `Vitals: ${input.vitals.map((v) => `${v.display} ${v.value}`).join("; ")}. Exam limited to telehealth observation.`
    : "Exam limited to telehealth observation. No vitals recorded.";
  const assessment = found.length
    ? found.map(([, label]) => `${label[0]!.toUpperCase()}${label.slice(1)}`).join("; ") +
      ". Clinician to confirm."
    : "Not discussed.";
  const plan = clinicianLines.length
    ? `Discussed with patient: ${clinicianLines.slice(-2).join(" ")} Return precautions given.`
    : "Supportive care. Return precautions given. Follow up as needed.";
  return {
    subjective,
    objective,
    assessment,
    plan,
    suggestedIcd10: found
      .map((f) => f[2])
      .filter((x): x is { code: string; display: string } => x !== null)
      .slice(0, 3),
  };
}
