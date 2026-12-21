import type { Server as HttpServer } from "node:http";
import { Injectable } from "@nestjs/common";
import { Server, type Socket } from "socket.io";
import { z } from "zod";
import { anyRoleHasPermission, createLogger, Permission, type Role } from "@caregrid/shared";
import { SessionService } from "../auth/session.service.js";
import { AuditService } from "../audit/audit.service.js";
import { PrismaService } from "../database/prisma.service.js";
import { FeatureFlagService } from "../features/feature-flag.service.js";
import { TelehealthService } from "./telehealth.service.js";

const log = createLogger({ name: "realtime" });

interface Peer {
  role: "clinician" | "patient";
  userId: string | null;
  sessionId: string;
  organizationId: string;
  facilityId: string;
  patientId: string;
  displayName: string;
}

const JoinStaff = z.object({ token: z.string().min(10), sessionId: z.uuid(), organizationId: z.uuid() });
const JoinPatient = z.object({ pass: z.string().min(10) });
const Rtc = z.object({ type: z.enum(["offer", "answer", "ice"]), data: z.unknown() });
const ChatSend = z.object({ id: z.uuid(), body: z.string().trim().min(1).max(2000) });
const Transcript = z.object({
  text: z.string().trim().min(1).max(2000),
  startMs: z.number().int().min(0),
  endMs: z.number().int().min(0),
});
const Media = z.object({ audio: z.boolean(), video: z.boolean() });

/**
 * Realtime channel for telehealth (Socket.IO at /rt): WebRTC signaling (offer/answer/ICE relay),
 * waiting room and admit, chat with delivery acks and history, typing, live transcript, end visit.
 * Media is peer-to-peer and DTLS-SRTP encrypted; only signaling passes through the server.
 * Every event is authorized against the peer's room membership; nothing PHI is logged.
 */
@Injectable()
export class RealtimeServer {
  private io?: Server;

  constructor(
    private readonly sessions: SessionService,
    private readonly db: PrismaService,
    private readonly telehealth: TelehealthService,
    private readonly flags: FeatureFlagService,
    private readonly audit: AuditService,
  ) {}

  attach(http: HttpServer) {
    this.io = new Server(http, {
      path: "/rt",
      serveClient: false,
      cors: { origin: false },
      maxHttpBufferSize: 64_000,
    });
    this.io.on("connection", (socket) => this.onConnection(socket));
  }

  async close() {
    await this.io?.close();
  }

  private room(sid: string) {
    return `s:${sid}`;
  }

  private onConnection(socket: Socket) {
    let peer: Peer | null = null;
    const fail = (code: string, message: string) => socket.emit("error-event", { code, message });

    socket.on("join", async (raw: unknown, ack?: (r: unknown) => void) => {
      try {
        peer = await this.authenticate(raw);
        if (!peer) {
          ack?.({ ok: false, code: "NOT_ALLOWED" });
          return;
        }
        await socket.join(this.room(peer.sessionId));
        const state = await this.db.withContext(
          { organizationId: peer.organizationId, userId: peer.userId },
          async (tx) => {
            const s = await tx.telehealthSession.findFirstOrThrow({ where: { id: peer!.sessionId } });
            const history = await tx.chatMessage.findMany({
              where: { sessionId: peer!.sessionId },
              orderBy: { sentAt: "asc" },
              take: 200,
            });
            const transcript =
              peer!.role === "clinician"
                ? await tx.transcriptSegment.findMany({
                    where: { sessionId: peer!.sessionId },
                    orderBy: { startMs: "asc" },
                    take: 500,
                  })
                : [];
            return { s, history, transcript };
          },
        );
        if (state.s.status === "ENDED") {
          ack?.({ ok: false, code: "VISIT_ENDED" });
          return;
        }
        const chatEnabled = await this.flags.isEnabled("telehealth.chat", {
          organizationId: peer.organizationId,
          facilityId: peer.facilityId,
        });
        await this.audit.record({
          action: "READ",
          outcome: "SUCCESS",
          organizationId: peer.organizationId,
          facilityId: peer.facilityId,
          userId: peer.userId,
          actorRoles: [peer.role === "patient" ? "PATIENT" : "CLINICIAN"],
          patientId: peer.patientId,
          resourceType: "TelehealthSession",
          resourceId: peer.sessionId,
          metadata: { event: "join" },
        });
        socket
          .to(this.room(peer.sessionId))
          .emit("peer-joined", { role: peer.role, displayName: peer.displayName });
        ack?.({
          ok: true,
          role: peer.role,
          status: state.s.status,
          admitted: state.s.admittedAt !== null,
          audioOnly: state.s.audioOnly,
          transcriptionConsent: state.s.transcriptionConsentAt !== null,
          chatEnabled,
          iceServers: this.telehealth.iceServers(peer.sessionId),
          history: state.history.map((m) => ({
            id: m.id,
            senderRole: m.senderRole,
            body: m.body,
            sentAt: m.sentAt,
          })),
          transcript: state.transcript.map((t) => ({ speaker: t.speaker, text: t.text, startMs: t.startMs })),
          peers: (await this.io!.in(this.room(peer.sessionId)).fetchSockets())
            .filter((s) => s.id !== socket.id)
            .map((s) => s.data.role as string),
        });
        socket.data.role = peer.role;
      } catch (err) {
        log.warn({ err: (err as Error).name }, "join failed");
        ack?.({ ok: false, code: "JOIN_FAILED" });
      }
    });

    socket.on("admit", async () => {
      if (!peer || peer.role !== "clinician") return fail("NOT_ALLOWED", "Only the clinician can admit");
      await this.db.withContext({ organizationId: peer.organizationId, userId: peer.userId }, (tx) =>
        tx.telehealthSession.update({
          where: { id: peer!.sessionId },
          data: { admittedAt: new Date(), status: "LIVE" },
        }),
      );
      this.io!.to(this.room(peer.sessionId)).emit("admitted", {});
    });

    socket.on("rtc", async (raw: unknown) => {
      if (!peer) return;
      const msg = Rtc.safeParse(raw);
      if (!msg.success) return;
      if (peer.role === "patient" && !(await this.isAdmitted(peer)))
        return fail("WAITING", "Please wait to be admitted");
      socket.to(this.room(peer.sessionId)).emit("rtc", { from: peer.role, ...msg.data });
    });

    socket.on("media", (raw: unknown) => {
      if (!peer) return;
      const m = Media.safeParse(raw);
      if (m.success) socket.to(this.room(peer.sessionId)).emit("media", { from: peer.role, ...m.data });
    });

    socket.on("chat:send", async (raw: unknown, ack?: (r: unknown) => void) => {
      if (!peer) return ack?.({ ok: false });
      const msg = ChatSend.safeParse(raw);
      if (!msg.success) return ack?.({ ok: false, code: "INVALID" });
      if (
        !(await this.flags.isEnabled("telehealth.chat", {
          organizationId: peer.organizationId,
          facilityId: peer.facilityId,
        }))
      )
        return ack?.({ ok: false, code: "FEATURE_DISABLED" });
      const row = await this.db.withContext(
        { organizationId: peer.organizationId, userId: peer.userId },
        (tx) =>
          tx.chatMessage.upsert({
            where: { id: msg.data.id },
            create: {
              id: msg.data.id,
              organizationId: peer!.organizationId,
              sessionId: peer!.sessionId,
              senderRole: peer!.role,
              senderUserId: peer!.userId,
              body: msg.data.body,
            },
            update: {},
          }),
      );
      const out = { id: row.id, senderRole: row.senderRole, body: row.body, sentAt: row.sentAt };
      socket.to(this.room(peer.sessionId)).emit("chat:new", out);
      ack?.({ ok: true, id: row.id, sentAt: row.sentAt });
    });

    socket.on("chat:read", (raw: unknown) => {
      if (!peer) return;
      const r = z.object({ id: z.uuid() }).safeParse(raw);
      if (r.success) socket.to(this.room(peer.sessionId)).emit("chat:read", { id: r.data.id, by: peer.role });
    });

    socket.on("typing", () => {
      if (peer) socket.to(this.room(peer.sessionId)).emit("typing", { from: peer.role });
    });

    socket.on("transcript", async (raw: unknown) => {
      if (!peer) return;
      const t = Transcript.safeParse(raw);
      if (!t.success) return;
      const saved = await this.db.withContext(
        { organizationId: peer.organizationId, userId: peer.userId },
        async (tx) => {
          const s = await tx.telehealthSession.findFirstOrThrow({
            where: { id: peer!.sessionId },
            select: { transcriptionConsentAt: true },
          });
          // No transcript without the patient's consent (captured at check-in).
          if (!s.transcriptionConsentAt) return null;
          return tx.transcriptSegment.create({
            data: {
              organizationId: peer!.organizationId,
              sessionId: peer!.sessionId,
              speaker: peer!.role,
              text: t.data.text,
              startMs: t.data.startMs,
              endMs: Math.max(t.data.endMs, t.data.startMs),
            },
          });
        },
      );
      if (saved)
        this.io!.to(this.room(peer.sessionId)).emit("transcript", {
          speaker: saved.speaker,
          text: saved.text,
          startMs: saved.startMs,
        });
    });

    socket.on("end", async () => {
      if (!peer || peer.role !== "clinician") return;
      await this.db.withContext({ organizationId: peer.organizationId, userId: peer.userId }, (tx) =>
        tx.telehealthSession.update({
          where: { id: peer!.sessionId },
          data: { status: "ENDED", endedAt: new Date() },
        }),
      );
      this.io!.to(this.room(peer.sessionId)).emit("ended", {});
    });

    socket.on("disconnect", () => {
      if (peer) socket.to(this.room(peer.sessionId)).emit("peer-left", { role: peer.role });
    });
  }

  private async isAdmitted(peer: Peer) {
    const s = await this.db.withContext({ organizationId: peer.organizationId }, (tx) =>
      tx.telehealthSession.findFirst({
        where: { id: peer.sessionId },
        select: { admittedAt: true, status: true },
      }),
    );
    return !!s?.admittedAt && s.status !== "ENDED";
  }

  /** Staff: valid MFA session + clinician in that org who is the visit's provider or on the care team. Patient: signed visit pass. */
  private async authenticate(raw: unknown): Promise<Peer | null> {
    const patient = JoinPatient.safeParse(raw);
    if (patient.success) {
      const pass = this.telehealth.verifyPass(patient.data.pass);
      if (!pass) return null;
      return this.db.withContext({ organizationId: pass.org }, async (tx) => {
        const s = await tx.telehealthSession.findFirst({
          where: { id: pass.sid },
          include: { encounter: { select: { facilityId: true, patientId: true } } },
        });
        if (!s || !s.patientVerifiedAt) return null;
        return {
          role: "patient",
          userId: null,
          sessionId: s.id,
          organizationId: pass.org,
          facilityId: s.encounter.facilityId,
          patientId: s.encounter.patientId,
          displayName: "Patient",
        } as Peer;
      });
    }
    const staff = JoinStaff.safeParse(raw);
    if (!staff.success) return null;
    const principal = await this.sessions.authenticate(staff.data.token).catch(() => null);
    if (!principal || principal.kind !== "STAFF" || !principal.mfaVerified) return null;
    const { organizationId, sessionId } = staff.data;
    return this.db.withContext({ userId: principal.userId, organizationId }, async (tx) => {
      const roles = (
        await tx.roleAssignment.findMany({
          where: { userId: principal.userId, organizationId, revokedAt: null },
          select: { role: true },
        })
      ).map((r) => r.role as Role);
      if (!anyRoleHasPermission(roles, Permission.TELEHEALTH_HOST)) return null;
      const s = await tx.telehealthSession.findFirst({
        where: { id: sessionId },
        include: { encounter: { select: { facilityId: true, patientId: true, providerUserId: true } } },
      });
      if (!s) return null;
      const isProvider = s.encounter.providerUserId === principal.userId;
      const onCareTeam =
        isProvider ||
        (await tx.careRelationship.count({
          where: {
            patientId: s.encounter.patientId,
            userId: principal.userId,
            OR: [{ endsAt: null }, { endsAt: { gt: new Date() } }],
          },
        })) > 0;
      if (!onCareTeam) return null;
      const user = await tx.user.findFirst({
        where: { id: principal.userId },
        select: { displayName: true },
      });
      return {
        role: "clinician",
        userId: principal.userId,
        sessionId,
        organizationId,
        facilityId: s.encounter.facilityId,
        patientId: s.encounter.patientId,
        displayName: user?.displayName ?? "Clinician",
      } as Peer;
    });
  }
}
