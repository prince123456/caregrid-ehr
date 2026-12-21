"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { io, type Socket } from "socket.io-client";

export interface ChatMsg {
  id: string;
  senderRole: string;
  body: string;
  sentAt: string;
  pending?: boolean;
  read?: boolean;
}
export interface Segment {
  speaker: string;
  text: string;
  startMs: number;
}
interface JoinAck {
  ok: boolean;
  code?: string;
  role?: "clinician" | "patient";
  status?: string;
  admitted?: boolean;
  audioOnly?: boolean;
  transcriptionConsent?: boolean;
  chatEnabled?: boolean;
  iceServers?: RTCIceServer[];
  history?: ChatMsg[];
  transcript?: Segment[];
  peers?: string[];
}

export type RoomPhase = "connecting" | "waiting" | "ready" | "live" | "ended" | "error";

type SpeechRecognitionLike = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  start(): void;
  stop(): void;
  onresult:
    | ((e: {
        resultIndex: number;
        results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>;
      }) => void)
    | null;
  onend: (() => void) | null;
  onerror: ((e: { error: string }) => void) | null;
};

/**
 * One telehealth room: Socket.IO signaling + a single RTCPeerConnection using the "perfect
 * negotiation" pattern (clinician impolite, patient polite). Media is peer-to-peer and encrypted
 * (DTLS-SRTP); the server only relays signaling, chat and transcript text.
 */
export function useVisitRoom(join: Record<string, unknown> | null, opts: { audioOnly: boolean }) {
  const [phase, setPhase] = useState<RoomPhase>("connecting");
  const [error, setError] = useState<string | null>(null);
  const [role, setRole] = useState<"clinician" | "patient" | null>(null);
  const [peerPresent, setPeerPresent] = useState(false);
  const [admitted, setAdmitted] = useState(false);
  const [local, setLocal] = useState<MediaStream | null>(null);
  const [remote, setRemote] = useState<MediaStream | null>(null);
  const [chat, setChat] = useState<ChatMsg[]>([]);
  const [chatEnabled, setChatEnabled] = useState(true);
  const [transcript, setTranscript] = useState<Segment[]>([]);
  const [transcriptionConsent, setTranscriptionConsent] = useState(false);
  const [typing, setTyping] = useState(false);
  const [muted, setMuted] = useState(false);
  const [cameraOff, setCameraOff] = useState(opts.audioOnly);
  const [remoteMedia, setRemoteMedia] = useState({ audio: true, video: !opts.audioOnly });
  const [connState, setConnState] = useState<string>("new");
  const [listening, setListening] = useState(false);

  const socket = useRef<Socket | null>(null);
  const pc = useRef<RTCPeerConnection | null>(null);
  const ice = useRef<RTCIceServer[]>([]);
  const localRef = useRef<MediaStream | null>(null);
  const roleRef = useRef<"clinician" | "patient" | null>(null);
  const making = useRef(false);
  const ignoreOffer = useRef(false);
  const recog = useRef<SpeechRecognitionLike | null>(null);
  const startedAt = useRef(Date.now());
  const typingTimer = useRef<number | undefined>(undefined);

  const closePc = useCallback(() => {
    pc.current?.close();
    pc.current = null;
    setRemote(null);
    setConnState("new");
  }, []);

  const ensurePc = useCallback(() => {
    if (pc.current) return pc.current;
    const conn = new RTCPeerConnection({ iceServers: ice.current });
    pc.current = conn;
    const polite = roleRef.current === "patient";
    conn.onnegotiationneeded = async () => {
      try {
        making.current = true;
        await conn.setLocalDescription();
        socket.current?.emit("rtc", { type: "offer", data: conn.localDescription });
      } finally {
        making.current = false;
      }
    };
    conn.onicecandidate = (e) => {
      if (e.candidate) socket.current?.emit("rtc", { type: "ice", data: e.candidate });
    };
    conn.ontrack = (e) => {
      setRemote(e.streams[0] ?? new MediaStream([e.track]));
    };
    conn.onconnectionstatechange = () => {
      setConnState(conn.connectionState);
      if (conn.connectionState === "connected") setPhase("live");
      if (conn.connectionState === "failed") conn.restartIce();
    };
    (conn as RTCPeerConnection & { _polite?: boolean })._polite = polite;
    localRef.current?.getTracks().forEach((t) => conn.addTrack(t, localRef.current!));
    return conn;
  }, []);

  // Signaling: perfect negotiation.
  const onRtc = useCallback(
    async (msg: {
      type: "offer" | "answer" | "ice";
      data: RTCSessionDescriptionInit | RTCIceCandidateInit;
    }) => {
      const conn = ensurePc();
      const polite = roleRef.current === "patient";
      try {
        if (msg.type === "offer" || msg.type === "answer") {
          const desc = msg.data as RTCSessionDescriptionInit;
          const collision = desc.type === "offer" && (making.current || conn.signalingState !== "stable");
          ignoreOffer.current = !polite && collision;
          if (ignoreOffer.current) return;
          await conn.setRemoteDescription(desc);
          if (desc.type === "offer") {
            await conn.setLocalDescription();
            socket.current?.emit("rtc", { type: "answer", data: conn.localDescription });
          }
        } else {
          try {
            await conn.addIceCandidate(msg.data as RTCIceCandidateInit);
          } catch (err) {
            if (!ignoreOffer.current) throw err;
          }
        }
      } catch {
        /* transient negotiation errors recover on the next offer */
      }
    },
    [ensurePc],
  );

  useEffect(() => {
    if (!join) return;
    let cancelled = false;
    (async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true },
          video: opts.audioOnly ? false : { width: { ideal: 1280 }, height: { ideal: 720 } },
        });
        if (cancelled) return stream.getTracks().forEach((t) => t.stop());
        localRef.current = stream;
        setLocal(stream);
      } catch {
        setError(
          opts.audioOnly
            ? "Microphone access was blocked. Allow it in your browser to join."
            : "Camera or microphone access was blocked. Allow it in your browser, or join with audio only.",
        );
      }
      const s = io({ path: "/rt", transports: ["websocket", "polling"] });
      socket.current = s;
      s.on("connect", () => {
        s.emit("join", join, (ack: JoinAck) => {
          if (!ack.ok) {
            setPhase(ack.code === "VISIT_ENDED" ? "ended" : "error");
            setError(ack.code === "VISIT_ENDED" ? "This visit has ended." : "Could not join the visit.");
            return;
          }
          roleRef.current = ack.role!;
          setRole(ack.role!);
          ice.current = ack.iceServers ?? [];
          setChat(ack.history ?? []);
          setTranscript(ack.transcript ?? []);
          setChatEnabled(ack.chatEnabled ?? true);
          setTranscriptionConsent(Boolean(ack.transcriptionConsent));
          setAdmitted(Boolean(ack.admitted));
          const present = (ack.peers ?? []).length > 0;
          setPeerPresent(present);
          setPhase(ack.admitted ? (present ? "ready" : "waiting") : "waiting");
          // Clinician starts media negotiation when the patient is already admitted and present.
          if (ack.role === "clinician" && ack.admitted && present) ensurePc();
        });
      });
      s.on("peer-joined", (p: { role: string }) => {
        setPeerPresent(true);
        if (roleRef.current === "clinician")
          setAdmitted((a) => {
            if (a) {
              closePc();
              ensurePc();
            }
            return a;
          });
        void p;
      });
      s.on("peer-left", () => {
        setPeerPresent(false);
        closePc();
        setPhase((ph) => (ph === "ended" ? ph : "waiting"));
      });
      s.on("admitted", () => {
        setAdmitted(true);
        setPhase("ready");
        if (roleRef.current === "clinician") ensurePc();
      });
      s.on("rtc", onRtc);
      s.on("media", (m: { audio: boolean; video: boolean }) =>
        setRemoteMedia({ audio: m.audio, video: m.video }),
      );
      s.on("chat:new", (m: ChatMsg) => {
        setChat((c) => (c.some((x) => x.id === m.id) ? c : [...c, m]));
        s.emit("chat:read", { id: m.id });
      });
      s.on("chat:read", (r: { id: string }) =>
        setChat((c) => c.map((m) => (m.id === r.id ? { ...m, read: true } : m))),
      );
      s.on("typing", () => {
        setTyping(true);
        window.clearTimeout(typingTimer.current);
        typingTimer.current = window.setTimeout(() => setTyping(false), 2500);
      });
      s.on("transcript", (t: Segment) => setTranscript((x) => [...x, t]));
      s.on("ended", () => {
        setPhase("ended");
        closePc();
        localRef.current?.getTracks().forEach((t) => t.stop());
      });
      s.on("error-event", (e: { message: string }) => setError(e.message));
      s.on("disconnect", () => setConnState("signaling lost"));
    })();
    return () => {
      cancelled = true;
      socket.current?.close();
      closePc();
      recog.current?.stop();
      localRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, [join ? JSON.stringify(join) : null]);

  const admit = () => socket.current?.emit("admit");
  const end = () => socket.current?.emit("end");

  const toggleMute = () => {
    const next = !muted;
    localRef.current?.getAudioTracks().forEach((t) => (t.enabled = !next));
    setMuted(next);
    socket.current?.emit("media", { audio: !next, video: !cameraOff });
  };
  const toggleCamera = () => {
    const next = !cameraOff;
    localRef.current?.getVideoTracks().forEach((t) => (t.enabled = !next));
    setCameraOff(next);
    socket.current?.emit("media", { audio: !muted, video: !next });
  };

  const sendChat = (body: string) => {
    const id = crypto.randomUUID();
    const msg: ChatMsg = {
      id,
      senderRole: roleRef.current ?? "",
      body,
      sentAt: new Date().toISOString(),
      pending: true,
    };
    setChat((c) => [...c, msg]);
    socket.current?.emit(
      "chat:send",
      { id, body },
      (ack: { ok: boolean; sentAt?: string; code?: string }) => {
        setChat((c) =>
          c.map((m) => (m.id === id ? { ...m, pending: !ack.ok, sentAt: ack.sentAt ?? m.sentAt } : m)),
        );
        if (!ack.ok)
          setError(
            ack.code === "FEATURE_DISABLED" ? "Chat is turned off for this clinic." : "Message not sent.",
          );
      },
    );
  };
  const sendTyping = () => socket.current?.emit("typing");

  /** Live transcript from this device's microphone (browser speech recognition), with consent. */
  const toggleTranscript = () => {
    if (listening) {
      recog.current?.stop();
      recog.current = null;
      setListening(false);
      return;
    }
    const W = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    };
    const Ctor = W.SpeechRecognition ?? W.webkitSpeechRecognition;
    if (!Ctor) {
      setError("Live transcript needs Chrome or Edge. You can still type or paste notes for the AI draft.");
      return;
    }
    const r = new Ctor();
    r.continuous = true;
    r.interimResults = false;
    r.lang = "en-US";
    r.onresult = (e) => {
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i]!;
        if (res.isFinal) {
          const text = res[0].transcript.trim();
          if (text) {
            const startMs = Date.now() - startedAt.current;
            socket.current?.emit("transcript", { text, startMs, endMs: startMs + 1000 });
          }
        }
      }
    };
    r.onend = () => {
      if (recog.current === r) r.start(); // keep listening until turned off
    };
    r.onerror = (e) => {
      if (e.error === "not-allowed") {
        setError("Microphone permission is needed for live transcript.");
        recog.current = null;
        setListening(false);
      }
    };
    recog.current = r;
    r.start();
    setListening(true);
  };

  return {
    phase,
    error,
    setError,
    role,
    peerPresent,
    admitted,
    local,
    remote,
    chat,
    chatEnabled,
    transcript,
    transcriptionConsent,
    typing,
    muted,
    cameraOff,
    remoteMedia,
    connState,
    listening,
    admit,
    end,
    toggleMute,
    toggleCamera,
    sendChat,
    sendTyping,
    toggleTranscript,
  };
}
