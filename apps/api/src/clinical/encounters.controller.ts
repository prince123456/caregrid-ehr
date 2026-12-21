import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
} from "@nestjs/common";
import { z } from "zod";
import {
  anyRoleHasPermission,
  DataCategory,
  emptySections,
  missingForSignature,
  NoteSectionsSchema,
  Permission,
  renderSoap,
  telehealthBilling,
  VISIT_TYPES,
  VITAL_SIGNS,
  vitalLines,
  type NoteSections,
  type VitalKey,
} from "@caregrid/shared";
import { Audited, RequireFeature, RequirePermissions } from "../common/decorators.js";
import { AccessDeniedError } from "../common/errors.js";
import { RequestContextStore } from "../common/request-context.js";
import { ZodPipe } from "../common/zod-pipe.js";
import { PatientAccessService } from "../access/patient-access.service.js";
import { PrismaService, type Tx } from "../database/prisma.service.js";
import { FeatureFlagService } from "../features/feature-flag.service.js";
import { TelehealthService } from "../telehealth/telehealth.service.js";
import { ScribeService, type SoapDraft } from "../ai/scribe.service.js";
import { EcrService } from "../ecr/ecr.service.js";
import { Prisma } from "../generated/prisma/client.js";
import { contentHash, editedPercent } from "./note-metrics.js";

const StartBody = z.union([
  z.object({ appointmentId: z.uuid() }),
  z.object({
    patientId: z.uuid(),
    mode: z.enum(["IN_PERSON", "VIDEO", "AUDIO_ONLY"]),
    facilityId: z.uuid().optional(),
    visitType: z.enum(VISIT_TYPES.map((v) => v.key) as [string, ...string[]]).optional(),
  }),
]);
const SoapBody = z.object({
  subjective: z.string().max(20000),
  objective: z.string().max(20000),
  assessment: z.string().max(20000),
  plan: z.string().max(20000),
});
/** Structured note (CC, HPI, ROS, history, exam, A&P). The S/O/A/P text is rendered from it. */
const SectionsBody = z.object({ sections: NoteSectionsSchema, template: z.string().max(40).optional() });
const NoteBody = z.union([SectionsBody, SoapBody]);
const VitalsBody = z
  .object(Object.fromEntries(VITAL_SIGNS.map((v) => [v.key, z.number().min(v.min).max(v.max).optional()])))
  .refine((b) => Object.values(b).some((v) => v !== undefined), "Enter at least one vital sign");
const EncounterPatchBody = z.object({
  visitType: z.enum(VISIT_TYPES.map((v) => v.key) as [string, ...string[]]).optional(),
});
const SignBody = z.object({ attestation: z.literal(true) });
const AddendumBody = z.object({ text: z.string().trim().min(1).max(10000) });
const AiDraftBody = z.object({
  chiefComplaint: z.string().max(500).optional(),
  /** Optional typed/pasted transcript (in-person visits); telehealth uses the stored live transcript. */
  transcript: z.string().max(50000).optional(),
});
const ConditionBody = z.object({
  icd10: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z][0-9][0-9A-Z](\.[0-9A-Z]{1,4})?$/, "Use an ICD-10-CM code like J02.9"),
  display: z.string().trim().min(1).max(200),
  snomed: z.string().max(20).optional(),
});
const ObservationBody = z.object({
  loinc: z.string().trim().min(3).max(16),
  display: z.string().trim().min(1).max(100),
  valueNumber: z.number().optional(),
  valueText: z.string().max(200).optional(),
  unit: z.string().max(20).optional(),
});
const EndBody = z.object({ patientAtHome: z.boolean().default(true) });

/**
 * Visits: start (with a telehealth room for video/audio), SOAP note draft → AI draft → sign
 * (attestation, hash, AI edit %) → addenda, diagnoses (with eCR triggers), vitals, and end visit
 * (telehealth POS/modifier, ready to bill). Every call is ABAC-checked against the patient.
 */
@Controller("encounters")
export class EncountersController {
  constructor(
    private readonly db: PrismaService,
    private readonly access: PatientAccessService,
    private readonly flags: FeatureFlagService,
    private readonly telehealth: TelehealthService,
    private readonly scribe: ScribeService,
    private readonly ecr: EcrService,
  ) {}

  @Post()
  @RequirePermissions(Permission.PATIENT_CLINICAL_WRITE)
  @Audited({ action: "CREATE", resourceType: "Encounter" })
  async start(@Body(new ZodPipe(StartBody)) body: z.infer<typeof StartBody>) {
    const ctx = RequestContextStore.require();
    const tenant = ctx.tenant!;
    const userId = ctx.principal!.userId;

    const plan = await this.db.tenant(async (tx: Tx) => {
      if ("appointmentId" in body) {
        const a = await tx.appointment.findFirst({
          where: { id: body.appointmentId },
          include: { encounter: { select: { id: true } } },
        });
        if (!a) throw new BadRequestException({ code: "NOT_FOUND", message: "Appointment not found" });
        return {
          patientId: a.patientId,
          mode: a.mode,
          facilityId: a.facilityId,
          appointmentId: a.id,
          existing: a.encounter?.id ?? null,
          visitType: undefined as string | undefined,
        };
      }
      const facilityId = body.facilityId ?? tenant.facilityId ?? tenant.affiliatedFacilityIds[0];
      if (!facilityId)
        throw new BadRequestException({ code: "FACILITY_REQUIRED", message: "Choose a facility" });
      return {
        patientId: body.patientId,
        mode: body.mode,
        facilityId,
        appointmentId: null,
        existing: null,
        visitType: body.visitType,
      };
    });
    if (plan.existing) return { id: plan.existing, existing: true };
    if (!tenant.affiliatedFacilityIds.includes(plan.facilityId))
      throw new AccessDeniedError("NOT_AFFILIATED", "You do not work at that facility");

    if (plan.mode !== "IN_PERSON") {
      if (!anyRoleHasPermission(tenant.roles, Permission.TELEHEALTH_HOST))
        throw new AccessDeniedError("MISSING_PERMISSION", "Your role cannot host telehealth visits");
      const key = plan.mode === "VIDEO" ? "telehealth.video" : "telehealth.audio_only";
      const effective = await this.flags.current();
      if (!effective[key]?.enabled)
        throw new AccessDeniedError("FEATURE_DISABLED", "This visit type is not enabled here", {
          features: [key],
        });
    }

    // Starting a visit for an appointment you hold is a treatment relationship (from booking).
    await this.access.authorize(plan.patientId, DataCategory.CLINICAL, "write").catch(async (err) => {
      if (plan.appointmentId) throw err;
      // Ad-hoc visit: clinicians at the facility may start one; it creates the ENCOUNTER relationship.
      await this.access.authorize(plan.patientId, DataCategory.DEMOGRAPHICS, "read");
    });

    const result = await this.db.tenant(async (tx: Tx) => {
      const enc = await tx.encounter.create({
        data: {
          organizationId: tenant.organizationId!,
          facilityId: plan.facilityId,
          patientId: plan.patientId,
          providerUserId: userId,
          appointmentId: plan.appointmentId,
          mode: plan.mode,
          visitType: plan.visitType ?? (plan.mode === "IN_PERSON" ? "FOLLOW_UP" : "TELEHEALTH"),
        },
        select: { id: true, mode: true },
      });
      await tx.careRelationship.create({
        data: {
          organizationId: tenant.organizationId!,
          facilityId: plan.facilityId,
          patientId: plan.patientId,
          userId,
          kind: "ENCOUNTER",
          endsAt: new Date(Date.now() + 90 * 86_400_000),
          createdById: userId,
        },
      });
      await tx.note.create({
        data: {
          organizationId: tenant.organizationId!,
          encounterId: enc.id,
          patientId: plan.patientId,
          authorUserId: userId,
          sections: emptySections() as unknown as Prisma.InputJsonValue,
        },
      });
      if (plan.appointmentId)
        await tx.appointment.update({ where: { id: plan.appointmentId }, data: { status: "IN_PROGRESS" } });
      const link =
        enc.mode === "IN_PERSON"
          ? null
          : await this.telehealth.issueLink(tx, {
              organizationId: tenant.organizationId!,
              encounterId: enc.id,
              audioOnly: enc.mode === "AUDIO_ONLY",
            });
      return { id: enc.id, mode: enc.mode, telehealth: link };
    });
    ctx.audit.resourceId = result.id;
    ctx.audit.patientId = plan.patientId;
    return result;
  }

  private async load(id: string, mode: "read" | "write") {
    const enc = await this.db.tenant((tx: Tx) =>
      tx.encounter.findFirst({
        where: { id, deletedAt: null },
        select: {
          id: true,
          patientId: true,
          providerUserId: true,
          facilityId: true,
          mode: true,
          status: true,
          appointmentId: true,
        },
      }),
    );
    if (!enc) throw new BadRequestException({ code: "NOT_FOUND", message: "Encounter not found" });
    RequestContextStore.require().audit.resourceId = id;
    await this.access.authorize(enc.patientId, DataCategory.CLINICAL, mode);
    return enc;
  }

  @Get(":id")
  @RequirePermissions(Permission.PATIENT_RECORD_ACCESS)
  @Audited({ action: "READ", resourceType: "Encounter" })
  async get(@Param("id", new ParseUUIDPipe()) id: string) {
    await this.load(id, "read");
    return this.db.tenant(async (tx: Tx) => {
      const e = await tx.encounter.findFirstOrThrow({
        where: { id },
        include: {
          patient: {
            select: {
              id: true,
              mrn: true,
              givenName: true,
              familyName: true,
              birthDate: true,
              sex: true,
              state: true,
              labels: true,
              preferredName: true,
              preferredLanguage: true,
              phone: true,
              insurancePayer: true,
              pharmacy: true,
              allergies: { orderBy: { createdAt: "asc" } },
              medications: { orderBy: { createdAt: "asc" } },
              conditions: {
                where: { deletedAt: null },
                orderBy: { createdAt: "desc" },
                select: {
                  id: true,
                  icd10: true,
                  display: true,
                  clinicalStatus: true,
                  encounterId: true,
                  createdAt: true,
                },
              },
            },
          },
          notes: { include: { addenda: { orderBy: { createdAt: "asc" } } } },
          conditions: { where: { deletedAt: null }, orderBy: { createdAt: "asc" } },
          observations: { orderBy: { effectiveAt: "asc" } },
          session: {
            select: {
              id: true,
              status: true,
              audioOnly: true,
              patientVerifiedAt: true,
              consentAt: true,
              transcriptionConsentAt: true,
              admittedAt: true,
              endedAt: true,
              joinTokenExpiresAt: true,
            },
          },
          appointment: { select: { reason: true, startsAt: true } },
        },
      });
      const ecr = await tx.ecrReport.findMany({
        where: { encounterId: id },
        select: {
          id: true,
          triggerCode: true,
          triggerDisplay: true,
          jurisdiction: true,
          status: true,
          reportability: true,
          createdAt: true,
        },
      });
      return { ...e, ecrReports: ecr, aiProvider: this.scribe.provider };
    });
  }

  /** New patient link (the old one stops working). */
  @Post(":id/visit-link")
  @RequirePermissions(Permission.TELEHEALTH_HOST)
  @RequireFeature("telehealth")
  @Audited({ action: "UPDATE", resourceType: "TelehealthSession" })
  async rotateLink(@Param("id", new ParseUUIDPipe()) id: string) {
    const enc = await this.load(id, "write");
    if (enc.mode === "IN_PERSON")
      throw new BadRequestException({ code: "NOT_TELEHEALTH", message: "This is an in-person visit" });
    return this.db.tenant((tx: Tx) =>
      this.telehealth.issueLink(tx, {
        organizationId: RequestContextStore.require().tenant!.organizationId!,
        encounterId: id,
        audioOnly: enc.mode === "AUDIO_ONLY",
      }),
    );
  }

  /** Latest value of each vital sign recorded during this visit, formatted for the note. */
  private async vitals(tx: Tx, encounterId: string) {
    const obs = await tx.observation.findMany({
      where: { encounterId, loinc: { in: VITAL_SIGNS.map((v) => v.loinc) } },
      orderBy: { effectiveAt: "asc" },
    });
    const latest: Partial<Record<VitalKey, number>> = {};
    for (const o of obs) {
      const v = VITAL_SIGNS.find((x) => x.loinc === o.loinc);
      if (v && o.valueNumber !== null) latest[v.key] = o.valueNumber;
    }
    return vitalLines(latest);
  }

  @Put(":id/note")
  @RequirePermissions(Permission.PATIENT_CLINICAL_WRITE)
  @Audited({ action: "UPDATE", resourceType: "Note" })
  async saveDraft(
    @Param("id", new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(NoteBody)) body: z.infer<typeof NoteBody>,
  ) {
    await this.load(id, "write");
    const userId = RequestContextStore.require().principal!.userId;
    return this.db.tenant(async (tx: Tx) => {
      const note = await tx.note.findFirst({ where: { encounterId: id, deletedAt: null } });
      if (!note) throw new BadRequestException({ code: "NOT_FOUND", message: "Note not found" });
      if (note.status === "SIGNED")
        throw new ConflictException({
          code: "NOTE_SIGNED",
          message: "Signed notes cannot be changed; add an addendum",
        });
      if (note.authorUserId !== userId)
        throw new AccessDeniedError("NOT_AUTHOR", "Only the author can edit this draft");
      const data =
        "sections" in body
          ? {
              sections: body.sections as unknown as Prisma.InputJsonValue,
              template: body.template ?? note.template,
              ...renderSoap(body.sections, await this.vitals(tx, id)),
            }
          : // Free-text S/O/A/P editing: the note leaves structured mode.
            { ...body, sections: Prisma.DbNull };
      return tx.note.update({
        where: { id: note.id },
        data,
        select: {
          id: true,
          status: true,
          updatedAt: true,
          subjective: true,
          objective: true,
          assessment: true,
          plan: true,
        },
      });
    });
  }

  @Patch(":id")
  @RequirePermissions(Permission.PATIENT_CLINICAL_WRITE)
  @Audited({ action: "UPDATE", resourceType: "Encounter" })
  async patch(
    @Param("id", new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(EncounterPatchBody)) body: z.infer<typeof EncounterPatchBody>,
  ) {
    await this.load(id, "write");
    return this.db.tenant((tx: Tx) =>
      tx.encounter.update({ where: { id }, data: body, select: { id: true, visitType: true } }),
    );
  }

  /** Rooming: record a set of vital signs at once (FHIR vital-signs Observations with LOINC codes). */
  @Post(":id/vitals")
  @RequirePermissions(Permission.PATIENT_CLINICAL_WRITE)
  @Audited({ action: "CREATE", resourceType: "Observation" })
  async recordVitals(
    @Param("id", new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(VitalsBody)) body: z.infer<typeof VitalsBody>,
  ) {
    const ctx = RequestContextStore.require();
    const enc = await this.load(id, "write");
    const at = new Date();
    return this.db.tenant(async (tx: Tx) => {
      const rows = VITAL_SIGNS.filter((v) => body[v.key] !== undefined).map((v) => ({
        organizationId: ctx.tenant!.organizationId!,
        patientId: enc.patientId,
        encounterId: id,
        loinc: v.loinc,
        display: v.label,
        valueNumber: body[v.key] as number,
        unit: v.unit,
        effectiveAt: at,
        recordedById: ctx.principal!.userId,
      }));
      await tx.observation.createMany({ data: rows });
      await tx.encounter.updateMany({
        where: { id, roomedAt: null },
        data: { roomedAt: at, roomedById: ctx.principal!.userId },
      });
      ctx.audit.metadata.vitals = rows.map((r) => r.loinc);
      return { recorded: rows.length, vitals: await this.vitals(tx, id) };
    });
  }

  @Post(":id/note/ai-draft")
  @RequirePermissions(Permission.PATIENT_CLINICAL_WRITE)
  @RequireFeature("ai.ambient_scribe")
  @Audited({ action: "UPDATE", resourceType: "NoteAiDraft" })
  async aiDraft(
    @Param("id", new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(AiDraftBody)) body: z.infer<typeof AiDraftBody>,
  ) {
    const ctx = RequestContextStore.require();
    await this.load(id, "write");
    const input = await this.db.tenant(async (tx: Tx) => {
      const enc = await tx.encounter.findFirstOrThrow({
        where: { id },
        include: { session: true, appointment: { select: { reason: true } }, observations: true },
      });
      const segments = enc.session
        ? await tx.transcriptSegment.findMany({
            where: { sessionId: enc.session.id },
            orderBy: { startMs: "asc" },
          })
        : [];
      if (enc.session && segments.length > 0 && !enc.session.transcriptionConsentAt)
        throw new AccessDeniedError(
          "NO_TRANSCRIPTION_CONSENT",
          "The patient did not consent to transcription",
        );
      return { enc, segments };
    });
    const typed = (body.transcript ?? "")
      .split(/\n+/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => {
        const m = /^(patient|clinician|doctor|provider|dr\.?)\s*:\s*(.*)$/i.exec(l);
        return m
          ? { speaker: /patient/i.test(m[1]!) ? "patient" : "clinician", text: m[2]! }
          : { speaker: "patient", text: l };
      });
    const transcript = [...input.segments.map((s) => ({ speaker: s.speaker, text: s.text })), ...typed];
    if (transcript.length === 0)
      throw new BadRequestException({
        code: "NO_TRANSCRIPT",
        message: "There is no transcript yet. Turn on live transcript or paste visit notes.",
      });
    const { draft, model } = await this.scribe.draft({
      transcript,
      chiefComplaint: body.chiefComplaint ?? input.enc.appointment?.reason,
      vitals: input.enc.observations.map((o) => ({
        display: o.display,
        value: `${o.valueNumber ?? o.valueText ?? ""}${o.unit ? ` ${o.unit}` : ""}`,
      })),
    });
    ctx.audit.metadata.aiModel = model;
    ctx.audit.flags.add("AI_GENERATED");
    const userId = ctx.principal!.userId;
    return this.db.tenant(async (tx: Tx) => {
      const note = await tx.note.findFirstOrThrow({ where: { encounterId: id, deletedAt: null } });
      if (note.status === "SIGNED")
        throw new ConflictException({ code: "NOTE_SIGNED", message: "The note is already signed" });
      if (note.authorUserId !== userId)
        throw new AccessDeniedError("NOT_AUTHOR", "Only the author can edit this draft");
      const fill = (cur: string, next: string) => (cur.trim() ? cur : next);
      let data: Prisma.NoteUpdateInput;
      if (note.sections) {
        // Structured note: fill only empty sections; the clinician reviews every one before signing.
        const cur = NoteSectionsSchema.parse(note.sections);
        const next: NoteSections = {
          ...cur,
          cc: fill(
            cur.cc,
            body.chiefComplaint ??
              input.enc.appointment?.reason ??
              (draft.subjective.split(/(?<=[.!?])\s/)[0] ?? "").slice(0, 300),
          ),
          hpi: { ...cur.hpi, narrative: fill(cur.hpi.narrative, draft.subjective) },
          examNotes: fill(cur.examNotes, draft.objective),
          assessment: fill(cur.assessment, draft.assessment),
          plan: { ...cur.plan, narrative: fill(cur.plan.narrative, draft.plan) },
        };
        data = {
          aiDraft: draft as unknown as Prisma.InputJsonValue,
          aiModel: model,
          sections: next as unknown as Prisma.InputJsonValue,
          ...renderSoap(next, await this.vitals(tx, id)),
        };
      } else {
        data = {
          aiDraft: draft as unknown as Prisma.InputJsonValue,
          aiModel: model,
          subjective: fill(note.subjective, draft.subjective),
          objective: fill(note.objective, draft.objective),
          assessment: fill(note.assessment, draft.assessment),
          plan: fill(note.plan, draft.plan),
        };
      }
      const updated = await tx.note.update({
        where: { id: note.id },
        data,
        select: {
          id: true,
          subjective: true,
          objective: true,
          assessment: true,
          plan: true,
          sections: true,
          aiModel: true,
          status: true,
        },
      });
      return { note: updated, draft, model, status: "DRAFT_REQUIRES_CLINICIAN_REVIEW" };
    });
  }

  @Post(":id/note/sign")
  @RequirePermissions(Permission.NOTE_SIGN)
  @Audited({ action: "UPDATE", resourceType: "NoteSignature" })
  async sign(
    @Param("id", new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(SignBody)) _body: z.infer<typeof SignBody>,
  ) {
    const ctx = RequestContextStore.require();
    await this.load(id, "write");
    const userId = ctx.principal!.userId;
    return this.db.tenant(async (tx: Tx) => {
      const note = await tx.note.findFirstOrThrow({ where: { encounterId: id, deletedAt: null } });
      if (note.status === "SIGNED")
        throw new ConflictException({ code: "NOTE_SIGNED", message: "Already signed" });
      if (note.authorUserId !== userId)
        throw new AccessDeniedError("NOT_AUTHOR", "Only the author can sign this note");
      // Structured notes are re-rendered at signing so the signed text includes the latest vitals.
      const sections = note.sections ? NoteSectionsSchema.parse(note.sections) : null;
      const usesSections = sections !== null && JSON.stringify(sections) !== JSON.stringify(emptySections());
      const final = usesSections ? { ...note, ...renderSoap(sections, await this.vitals(tx, id)) } : note;
      const missing = usesSections
        ? missingForSignature(sections)
        : [
            ...(final.subjective.trim() ? [] : ["Subjective"]),
            ...(final.assessment.trim() ? [] : ["Assessment"]),
            ...(final.plan.trim() ? [] : ["Plan"]),
          ];
      if (missing.length > 0)
        throw new BadRequestException({
          code: "NOTE_INCOMPLETE",
          message: `Complete before signing: ${missing.join(", ")}`,
          missing,
        });
      const pct = note.aiDraft ? editedPercent(note.aiDraft as unknown as SoapDraft, final) : null;
      if (pct !== null) {
        ctx.audit.flags.add("AI_GENERATED");
        ctx.audit.metadata.aiEditedPercent = pct;
      }
      ctx.audit.resourceId = note.id;
      const signed = await tx.note.update({
        where: { id: note.id },
        data: {
          status: "SIGNED",
          signedAt: new Date(),
          signedById: userId,
          subjective: final.subjective,
          objective: final.objective,
          assessment: final.assessment,
          plan: final.plan,
          contentHash: contentHash(final),
          editedPercent: pct,
        },
        select: { id: true, status: true, signedAt: true, contentHash: true, editedPercent: true },
      });
      // A visit that already ended becomes billable once its note is signed.
      await tx.encounter.updateMany({
        where: { id, status: "OPEN", endedAt: { not: null } },
        data: { status: "READY_TO_BILL" },
      });
      return signed;
    });
  }

  @Post(":id/note/addenda")
  @RequirePermissions(Permission.PATIENT_CLINICAL_WRITE)
  @Audited({ action: "CREATE", resourceType: "NoteAddendum" })
  async addendum(
    @Param("id", new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(AddendumBody)) body: z.infer<typeof AddendumBody>,
  ) {
    const ctx = RequestContextStore.require();
    await this.load(id, "write");
    return this.db.tenant(async (tx: Tx) => {
      const note = await tx.note.findFirstOrThrow({ where: { encounterId: id, deletedAt: null } });
      if (note.status !== "SIGNED")
        throw new ConflictException({
          code: "NOTE_NOT_SIGNED",
          message: "Edit the draft directly; addenda are for signed notes",
        });
      return tx.noteAddendum.create({
        data: {
          organizationId: note.organizationId,
          noteId: note.id,
          authorUserId: ctx.principal!.userId,
          text: body.text,
        },
      });
    });
  }

  @Post(":id/conditions")
  @RequirePermissions(Permission.PATIENT_CLINICAL_WRITE)
  @Audited({ action: "CREATE", resourceType: "Condition" })
  async addCondition(
    @Param("id", new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ConditionBody)) body: z.infer<typeof ConditionBody>,
  ) {
    const ctx = RequestContextStore.require();
    const enc = await this.load(id, "write");
    const orgId = ctx.tenant!.organizationId!;
    const ecrOn = (await this.flags.current())["interop.ecr"]?.enabled ?? false;
    return this.db.tenant(async (tx: Tx) => {
      const condition = await tx.condition.create({
        data: {
          organizationId: orgId,
          patientId: enc.patientId,
          encounterId: id,
          icd10: body.icd10,
          snomed: body.snomed,
          display: body.display,
          recordedById: ctx.principal!.userId,
        },
      });
      const ecr = ecrOn
        ? await this.ecr.onCondition(tx, {
            conditionId: condition.id,
            icd10: body.icd10,
            encounterId: id,
            patientId: enc.patientId,
            organizationId: orgId,
          })
        : null;
      if (ecr) {
        ctx.audit.flags.add("ECR_GENERATED");
        ctx.audit.metadata.ecrId = ecr.id;
      }
      return { condition, ecr };
    });
  }

  @Post(":id/observations")
  @RequirePermissions(Permission.PATIENT_CLINICAL_WRITE)
  @Audited({ action: "CREATE", resourceType: "Observation" })
  async addObservation(
    @Param("id", new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ObservationBody)) body: z.infer<typeof ObservationBody>,
  ) {
    const ctx = RequestContextStore.require();
    const enc = await this.load(id, "write");
    if (body.valueNumber === undefined && !body.valueText)
      throw new BadRequestException({ code: "VALUE_REQUIRED", message: "Enter a value" });
    return this.db.tenant((tx: Tx) =>
      tx.observation.create({
        data: {
          organizationId: ctx.tenant!.organizationId!,
          patientId: enc.patientId,
          encounterId: id,
          loinc: body.loinc,
          display: body.display,
          valueNumber: body.valueNumber,
          valueText: body.valueText,
          unit: body.unit,
          recordedById: ctx.principal!.userId,
        },
      }),
    );
  }

  @Post(":id/end")
  @RequirePermissions(Permission.PATIENT_CLINICAL_WRITE)
  @Audited({ action: "UPDATE", resourceType: "Encounter" })
  async end(
    @Param("id", new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(EndBody)) body: z.infer<typeof EndBody>,
  ) {
    const enc = await this.load(id, "write");
    if (enc.status !== "OPEN")
      throw new ConflictException({ code: "ENCOUNTER_CLOSED", message: "The visit has already ended" });
    const billing = telehealthBilling(enc.mode, body.patientAtHome);
    return this.db.tenant(async (tx: Tx) => {
      const note = await tx.note.findFirst({
        where: { encounterId: id, deletedAt: null },
        select: { status: true },
      });
      const updated = await tx.encounter.update({
        where: { id },
        data: {
          endedAt: new Date(),
          status: note?.status === "SIGNED" ? "READY_TO_BILL" : "OPEN",
          placeOfService: billing?.placeOfService ?? null,
          telehealthModifier: billing?.modifier ?? null,
        },
        select: { id: true, status: true, endedAt: true, placeOfService: true, telehealthModifier: true },
      });
      if (enc.appointmentId)
        await tx.appointment.update({ where: { id: enc.appointmentId }, data: { status: "COMPLETED" } });
      await tx.telehealthSession.updateMany({
        where: { encounterId: id, status: { not: "ENDED" } },
        data: { status: "ENDED", endedAt: new Date() },
      });
      return updated;
    });
  }
}
