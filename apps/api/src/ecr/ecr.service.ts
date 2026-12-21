import { randomUUID } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { buildEicr, sandboxReportability, StaticTriggerCodes, type TriggerCodeSource } from "@caregrid/fhir";
import type { Tx } from "../database/prisma.service.js";
import type { Prisma } from "../generated/prisma/client.js";

/**
 * Electronic case reporting. When a diagnosis matches a reportable trigger code (RCTC), we build an
 * eICR (FHIR document Bundle) and send it to the public-health router. Release 1 uses a sandbox
 * router with a jurisdiction rule table in place of AIMS/RCKMS; production swaps in the AIMS
 * transport without changing callers.
 */
@Injectable()
export class EcrService {
  private readonly triggers: TriggerCodeSource = new StaticTriggerCodes();
  /** Jurisdiction exceptions (condition names not reportable there). Configurable rule table. */
  private readonly exceptions: Record<string, string[]> = {};

  async onCondition(
    tx: Tx,
    input: {
      conditionId: string;
      icd10: string;
      encounterId: string;
      patientId: string;
      organizationId: string;
    },
  ) {
    const trigger = this.triggers.match(input.icd10, "ICD-10-CM");
    if (!trigger) return null;
    const [patient, encounter] = await Promise.all([
      tx.patient.findFirstOrThrow({ where: { id: input.patientId } }),
      tx.encounter.findFirstOrThrow({ where: { id: input.encounterId } }),
    ]);
    const [facility, organization, provider] = await Promise.all([
      tx.facility.findFirstOrThrow({ where: { id: encounter.facilityId } }),
      tx.organization.findFirstOrThrow({ where: { id: input.organizationId } }),
      tx.user.findFirstOrThrow({
        where: { id: encounter.providerUserId },
        select: { id: true, displayName: true },
      }),
    ]);
    // Jurisdiction: the patient's state of residence, else the facility's state.
    const jurisdiction = patient.state ?? facility.state;
    const reportId = randomUUID();
    const eicr = buildEicr({
      reportId,
      patient,
      encounter: {
        id: encounter.id,
        startedAt: encounter.startedAt,
        mode: encounter.mode,
        facilityId: encounter.facilityId,
      },
      facility: { id: facility.id, name: facility.name, state: facility.state, npi: facility.npi },
      organization: { id: organization.id, name: organization.name },
      provider,
      trigger,
      conditionId: input.conditionId,
      now: new Date(),
    });
    const rr = sandboxReportability(trigger, jurisdiction, this.exceptions);
    return tx.ecrReport.create({
      data: {
        id: reportId,
        organizationId: input.organizationId,
        patientId: input.patientId,
        encounterId: input.encounterId,
        triggerCode: trigger.code,
        triggerSystem: trigger.system,
        triggerDisplay: trigger.display,
        jurisdiction,
        status: rr.determination === "NOT_REPORTABLE" ? "NOT_REPORTABLE" : "REPORTABLE",
        eicr: eicr as Prisma.InputJsonValue,
        reportability: rr as unknown as Prisma.InputJsonValue,
        submittedAt: new Date(),
      },
      select: {
        id: true,
        triggerCode: true,
        triggerDisplay: true,
        jurisdiction: true,
        status: true,
        reportability: true,
      },
    });
  }
}
