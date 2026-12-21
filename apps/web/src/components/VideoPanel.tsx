"use client";

import { useEffect, useRef, useState } from "react";
import type { useVisitRoom } from "@/lib/rtc";

type Room = ReturnType<typeof useVisitRoom>;

function Video({
  stream,
  className,
  muted,
}: {
  stream: MediaStream | null;
  className: string;
  muted?: boolean;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (ref.current && ref.current.srcObject !== stream) ref.current.srcObject = stream;
  }, [stream]);
  return <video ref={ref} className={className} autoPlay playsInline muted={muted} />;
}

export function VideoPanel({
  room,
  audioOnly,
  peerLabel,
  waitingText,
}: {
  room: Room;
  audioOnly: boolean;
  peerLabel: string;
  waitingText: string;
}) {
  const live = room.remote !== null;
  const showRemoteVideo = live && !audioOnly && room.remoteMedia.video;
  return (
    <div>
      <div className="video-stage">
        {/* Remote audio always plays through the element, even when video is off. */}
        <Video stream={room.remote} className="remote" />
        {!showRemoteVideo && (
          <div className="overlay">
            {live ? (
              <div className="audio-only">
                <div className="pulse">{peerLabel.slice(0, 1)}</div>
                <div style={{ color: "#fff" }}>{peerLabel}</div>
                <div className="small">
                  {audioOnly ? "Audio-only visit" : "Camera off"}
                  {!room.remoteMedia.audio ? " · muted" : ""}
                </div>
              </div>
            ) : (
              <div>
                <div style={{ fontSize: 30, marginBottom: 8 }}>{room.phase === "ended" ? "✓" : "⏳"}</div>
                <div style={{ color: "#fff", fontWeight: 600 }}>
                  {room.phase === "ended" ? "Visit ended" : waitingText}
                </div>
                {room.phase !== "ended" && room.connState !== "new" && (
                  <div className="small">Connection: {room.connState}</div>
                )}
              </div>
            )}
          </div>
        )}
        {!audioOnly && room.local && <Video stream={room.local} className="local" muted />}
        <div className="status">
          <span
            className={`badge ${room.phase === "live" ? "ok" : room.phase === "ended" ? "grey" : "warn"}`}
          >
            {room.phase === "live" ? "Live · encrypted" : room.phase}
          </span>
        </div>
      </div>
      {room.phase !== "ended" && (
        <div className="controls">
          <button
            className={`btn round ${room.muted ? "danger" : ""}`}
            onClick={room.toggleMute}
            title={room.muted ? "Unmute" : "Mute"}
            aria-label={room.muted ? "Unmute" : "Mute"}
          >
            {room.muted ? "🔇" : "🎤"}
          </button>
          {!audioOnly && (
            <button
              className={`btn round ${room.cameraOff ? "danger" : ""}`}
              onClick={room.toggleCamera}
              title={room.cameraOff ? "Turn camera on" : "Turn camera off"}
              aria-label="Camera"
            >
              {room.cameraOff ? "🚫" : "📷"}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function ChatPanel({ room, me }: { room: Room; me: string }) {
  const [text, setText] = useState("");
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Braces matter: newer browsers return a Promise from scrollIntoView, which React would treat as a cleanup.
    end.current?.scrollIntoView({ block: "nearest" });
  }, [room.chat.length]);
  if (!room.chatEnabled) return <p className="muted small">Chat is turned off for this clinic.</p>;
  return (
    <div className="chat">
      <div className="msgs">
        {room.chat.length === 0 && <div className="muted small">No messages yet.</div>}
        {room.chat.map((m) => (
          <div key={m.id} className={`msg ${m.senderRole === me ? "mine" : ""}`}>
            <div>{m.body}</div>
            <div className="meta">
              {m.senderRole === "patient" ? "Patient" : "Clinician"} ·{" "}
              {new Date(m.sentAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
              {m.senderRole === me && (m.pending ? " · sending" : m.read ? " · read" : " · delivered")}
            </div>
          </div>
        ))}
        <div ref={end} />
      </div>
      {room.typing && (
        <div className="small muted">{me === "patient" ? "Clinician" : "Patient"} is typing…</div>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim()) {
            room.sendChat(text.trim());
            setText("");
          }
        }}
      >
        <input
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            room.sendTyping();
          }}
          placeholder="Type a message"
          maxLength={2000}
          disabled={room.phase === "ended"}
        />
        <button className="btn primary" disabled={room.phase === "ended"}>
          Send
        </button>
      </form>
    </div>
  );
}
