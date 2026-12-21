import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { APP_CONFIG, type AppConfig } from "../config/config.js";
import { AccessDeniedError } from "../common/errors.js";
import { PrismaService, type Tx } from "../database/prisma.service.js";
import { AuditService } from "../audit/audit.service.js";
import { FeatureFlagService } from "../features/feature-flag.service.js";

export interface VisitPass {
  sid: string;
  org: string;
  exp: number;
}

const VERIFY_ATTEMPTS = 5;

/**
 * Telehealth sessions: opaque patient join links (only the hash is stored), patient identity check
 * (date of birth), location capture with a licensure check, consent capture, signed visit passes
 * for the realtime channel, and ICE (STUN/TURN) credentials.
 */
@Injectable()
export class TelehealthService {
  private readonly attempts = new Map<string, number>();

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly db: PrismaService,
    private readonly audit: AuditService,
    private readonly flags: FeatureFlagService,
  ) {}

  static hashToken(token: string) {
    return createHash("sha256").update(token).digest("hex");
  }

  /** Creates (or rotates) the session's join link. The raw token is returned once and never stored. */
  async issueLink(tx: Tx, input: { organizationId: string; encounterId: string; audioOnly: boolean }) {
    const token = randomBytes(24).toString("base64url");
    const joinTokenHash = TelehealthService.hashToken(token);
    const joinTokenExpiresAt = new Date(Date.now() + this.config.TELEHEALTH_LINK_HOURS * 3_600_000);
    const session = await tx.telehealthSession.upsert({
      where: { encounterId: input.encounterId },
      create: {
        organizationId: input.organizationId,
        encounterId: input.encounterId,
        joinTokenHash,
        joinTokenExpiresAt,
        audioOnly: input.audioOnly,
      },
      update: { joinTokenHash, joinTokenExpiresAt },
      select: { id: true, status: true },
    });
    return { sessionId: session.id, token, joinPath: `/visit/#${token}`, expiresAt: joinTokenExpiresAt };
  }

  private async resolveToken(token: string) {
    if (!/^[A-Za-z0-9_-]{20,64}$/.test(token))
      throw new NotFoundException({ code: "VISIT_NOT_FOUND", message: "This visit link is not valid" });
    const hash = TelehealthService.hashToken(token);
    const rows = await this.db.withContext(
      {},
      (tx) =>
        tx.$queryRaw<Array<{ session_id: string; organization_id: string; encounter_id: string }>>`
        SELECT * FROM telehealth_resolve_join_token(${hash})`,
    );
    const r = rows[0];
    if (!r)
      throw new NotFoundException({
        code: "VISIT_NOT_FOUND",
        message: "This visit link has expired or is not valid",
      });
    return { hash, sessionId: r.session_id, organizationId: r.organization_id, encounterId: r.encounter_id };
  }

  /** What the patient sees before verifying: no PHI, only the clinician and visit type. */
  async preview(token: string) {
    const r = await this.resolveToken(token);
    return this.db.withContext({ organizationId: r.organizationId }, async (tx) => {
      const enc = await tx.encounter.findFirstOrThrow({
        where: { id: r.encounterId },
        select: {
          mode: true,
          providerUserId: true,
          facilityId: true,
          appointment: { select: { startsAt: true } },
        },
      });
      const [provider, facility, session] = await Promise.all([
        tx.user.findFirst({ where: { id: enc.providerUserId }, select: { displayName: true } }),
        tx.facility.findFirst({ where: { id: enc.facilityId }, select: { name: true } }),
        tx.telehealthSession.findFirstOrThrow({
          where: { id: r.sessionId },
          select: { status: true, audioOnly: true },
        }),
      ]);
      const chat = await this.flags.isEnabled("telehealth.chat", {
        organizationId: r.organizationId,
        facilityId: enc.facilityId,
      });
      return {
        providerName: provider?.displayName ?? "Your clinician",
        facilityName: facility?.name ?? "",
        mode: enc.mode,
        audioOnly: session.audioOnly,
        status: session.status,
        scheduledFor: enc.appointment?.startsAt ?? null,
        chatEnabled: chat,
      };
    });
  }

  /**
   * Patient check-in: confirm identity (date of birth), record the state the patient is in right now
   * and check the clinician is licensed there (state license or compact privilege), capture consent.
   */
  async verify(input: {
    token: string;
    birthDate: string;
    locationState: string;
    consent: boolean;
    transcriptionConsent: boolean;
  }) {
    const r = await this.resolveToken(input.token);
    const tries = this.attempts.get(r.hash) ?? 0;
    if (tries >= VERIFY_ATTEMPTS)
      throw new AccessDeniedError("TOO_MANY_ATTEMPTS", "Too many attempts. Please call the clinic.");
    if (!input.consent)
      throw new BadRequestException({
        code: "CONSENT_REQUIRED",
        message: "Consent to a telehealth visit is required",
      });

    const result = await this.db.withContext({ organizationId: r.organizationId }, async (tx) => {
      const enc = await tx.encounter.findFirstOrThrow({
        where: { id: r.encounterId },
        select: { patientId: true, providerUserId: true, facilityId: true },
      });
      const patient = await tx.patient.findFirstOrThrow({
        where: { id: enc.patientId },
        select: { birthDate: true },
      });
      if (patient.birthDate.toISOString().slice(0, 10) !== input.birthDate)
        return { ok: false as const, enc };
      const today = new Date(new Date().toISOString().slice(0, 10));
      const license = await tx.providerLicense.findFirst({
        where: {
          userId: enc.providerUserId,
          state: input.locationState,
          revokedAt: null,
          expiresAt: { gte: today },
        },
        select: { kind: true },
      });
      if (!license) return { ok: true as const, licensed: false as const, enc };
      await tx.telehealthSession.update({
        where: { id: r.sessionId },
        data: {
          patientVerifiedAt: new Date(),
          consentAt: new Date(),
          transcriptionConsentAt: input.transcriptionConsent ? new Date() : null,
        },
      });
      await tx.encounter.update({
        where: { id: r.encounterId },
        data: { patientLocationState: input.locationState },
      });
      return { ok: true as const, licensed: true as const, licenseKind: license.kind, enc };
    });

    const base = {
      organizationId: r.organizationId,
      facilityId: result.enc.facilityId,
      userId: null,
      actorRoles: ["PATIENT"],
      patientId: result.enc.patientId,
      resourceType: "TelehealthSession",
      resourceId: r.sessionId,
    };
    if (!result.ok) {
      this.attempts.set(r.hash, tries + 1);
      await this.audit.record({
        ...base,
        action: "ACCESS_DENIED",
        outcome: "DENIED",
        reason: "IDENTITY_MISMATCH",
      });
      throw new AccessDeniedError(
        "IDENTITY_MISMATCH",
        "We could not confirm your details. Check your date of birth.",
      );
    }
    if (!result.licensed) {
      await this.audit.record({
        ...base,
        action: "ACCESS_DENIED",
        outcome: "DENIED",
        reason: "PROVIDER_NOT_LICENSED_IN_STATE",
        metadata: { state: input.locationState },
      });
      throw new AccessDeniedError(
        "PROVIDER_NOT_LICENSED_IN_STATE",
        `Your clinician is not licensed to see patients located in ${input.locationState}. The clinic will contact you to reschedule.`,
      );
    }
    this.attempts.delete(r.hash);
    await this.audit.record({
      ...base,
      action: "LOGIN",
      outcome: "SUCCESS",
      metadata: {
        state: input.locationState,
        licenseKind: result.licenseKind,
        transcriptionConsent: input.transcriptionConsent,
      },
    });
    return {
      pass: this.signPass({ sid: r.sessionId, org: r.organizationId, exp: Date.now() + 4 * 3_600_000 }),
      sessionId: r.sessionId,
    };
  }

  signPass(p: VisitPass): string {
    const body = Buffer.from(JSON.stringify(p)).toString("base64url");
    const mac = createHmac("sha256", this.config.SESSION_SIGNING_KEY)
      .update(`visit.${body}`)
      .digest("base64url");
    return `${body}.${mac}`;
  }

  verifyPass(pass: string): VisitPass | null {
    const [body, mac] = pass.split(".");
    if (!body || !mac) return null;
    const expected = createHmac("sha256", this.config.SESSION_SIGNING_KEY).update(`visit.${body}`).digest();
    const got = Buffer.from(mac, "base64url");
    if (got.length !== expected.length || !timingSafeEqual(got, expected)) return null;
    try {
      const p = JSON.parse(Buffer.from(body, "base64url").toString()) as VisitPass;
      return p.exp > Date.now() ? p : null;
    } catch {
      return null;
    }
  }

  /** STUN plus TURN. TURN uses coturn's shared-secret REST credentials when configured. */
  iceServers(sessionId: string): Array<{ urls: string[]; username?: string; credential?: string }> {
    const servers: Array<{ urls: string[]; username?: string; credential?: string }> = [];
    if (this.config.stunUrls.length) servers.push({ urls: this.config.stunUrls });
    if (this.config.turnUrls.length) {
      if (this.config.TURN_SHARED_SECRET) {
        const username = `${Math.floor(Date.now() / 1000) + 4 * 3600}:${sessionId}`;
        const credential = createHmac("sha1", this.config.TURN_SHARED_SECRET)
          .update(username)
          .digest("base64");
        servers.push({ urls: this.config.turnUrls, username, credential });
      } else if (this.config.TURN_USERNAME && this.config.TURN_CREDENTIAL) {
        servers.push({
          urls: this.config.turnUrls,
          username: this.config.TURN_USERNAME,
          credential: this.config.TURN_CREDENTIAL,
        });
      }
    }
    return servers;
  }
}
