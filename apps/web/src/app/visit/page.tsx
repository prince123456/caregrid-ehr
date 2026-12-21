"use client";

import { useEffect, useMemo, useState } from "react";
import { ChatPanel, VideoPanel } from "@/components/VideoPanel";
import { useVisitRoom } from "@/lib/rtc";

const STATES =
  "AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY".split(
    " ",
  );

interface Preview {
  providerName: string;
  facilityName: string;
  mode: string;
  audioOnly: boolean;
  status: string;
  scheduledFor: string | null;
  chatEnabled: boolean;
}

async function post<T>(path: string, body: unknown): Promise<T> {
  const r = await fetch(`/api/v1${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(j.message ?? "Something went wrong");
  return j as T;
}

function Room({ pass, preview }: { pass: string; preview: Preview }) {
  const join = useMemo(() => ({ pass }), [pass]);
  const room = useVisitRoom(join, { audioOnly: preview.audioOnly });
  const waiting = !room.admitted
    ? `You're in the waiting room. ${preview.providerName} will let you in shortly.`
    : "Connecting to your clinician…";
  return (
    <div className="grid visit" style={{ maxWidth: 1100, margin: "0 auto" }}>
      <div className="card">
        <div className="row between" style={{ marginBottom: 10 }}>
          <div>
            <h2 style={{ margin: 0 }}>{preview.providerName}</h2>
            <div className="small muted">{preview.facilityName}</div>
          </div>
          {room.listening ? (
            <button className="btn sm danger" onClick={room.toggleTranscript}>
              Stop transcript
            </button>
          ) : room.transcriptionConsent && room.phase === "live" ? (
            <button className="btn sm" onClick={room.toggleTranscript}>
              Share transcript
            </button>
          ) : null}
        </div>
        {room.error && <div className="alert bad">{room.error}</div>}
        <VideoPanel
          room={room}
          audioOnly={preview.audioOnly}
          peerLabel={preview.providerName}
          waitingText={waiting}
        />
        {room.phase === "ended" && (
          <div className="alert ok" style={{ marginTop: 12 }}>
            Your visit has ended. You can close this page. Your clinic will share your visit summary.
          </div>
        )}
      </div>
      <div className="card">
        <h2>Messages</h2>
        <ChatPanel room={room} me="patient" />
        <p className="small muted" style={{ marginTop: 10 }}>
          Your video and audio go directly between you and your clinician and are encrypted. Chat messages are
          saved to your medical record.
        </p>
      </div>
    </div>
  );
}

export default function VisitPage() {
  const [token, setToken] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dob, setDob] = useState("");
  const [state, setState] = useState("");
  const [consent, setConsent] = useState(false);
  const [tconsent, setTconsent] = useState(false);
  const [pass, setPass] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    // The token lives in the URL fragment: browsers never send it to the server or to logs.
    const t = window.location.hash.slice(1);
    if (!t) {
      setError("This visit link is incomplete. Use the full link your clinic sent you.");
      return;
    }
    setToken(t);
    post<Preview>("/visit/preview", { token: t })
      .then(setPreview)
      .catch((e: Error) => setError(e.message));
  }, []);

  async function checkIn(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await post<{ pass: string }>("/visit/verify", {
        token,
        birthDate: dob,
        locationState: state,
        consent,
        transcriptionConsent: tconsent,
      });
      setPass(r.pass);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ minHeight: "100vh" }}>
      <header className="topbar">
        <span className="logo">
          <span>C</span>CareGrid Telehealth
        </span>
      </header>
      <main className="page">
        {pass && preview ? (
          <Room pass={pass} preview={preview} />
        ) : (
          <div className="card" style={{ maxWidth: 480, margin: "24px auto" }}>
            <h1>Join your visit</h1>
            {preview && (
              <p className="muted">
                {preview.mode === "AUDIO_ONLY" ? "Audio" : "Video"} visit with <b>{preview.providerName}</b>,{" "}
                {preview.facilityName}
                {preview.scheduledFor &&
                  ` at ${new Date(preview.scheduledFor).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`}
                .
              </p>
            )}
            {error && <div className="alert bad">{error}</div>}
            {preview && (
              <form onSubmit={checkIn}>
                <div className="field">
                  <label htmlFor="dob">Your date of birth</label>
                  <input id="dob" type="date" value={dob} onChange={(e) => setDob(e.target.value)} required />
                </div>
                <div className="field">
                  <label htmlFor="state">Which state are you in right now?</label>
                  <select id="state" value={state} onChange={(e) => setState(e.target.value)} required>
                    <option value="">Choose…</option>
                    {STATES.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                  <div className="small muted" style={{ marginTop: 4 }}>
                    Clinicians can only treat you where they are licensed.
                  </div>
                </div>
                <label className="check field">
                  <input
                    type="checkbox"
                    checked={consent}
                    onChange={(e) => setConsent(e.target.checked)}
                    required
                  />{" "}
                  I consent to receive care by telehealth. I understand I can ask for an in-person visit
                  instead.
                </label>
                <label className="check field">
                  <input type="checkbox" checked={tconsent} onChange={(e) => setTconsent(e.target.checked)} />{" "}
                  Optional: I agree to the visit being transcribed so my clinician can write notes faster. The
                  audio is not recorded.
                </label>
                <button
                  className="btn primary"
                  disabled={busy}
                  style={{ width: "100%", justifyContent: "center" }}
                >
                  {busy ? "Checking…" : "Continue to waiting room"}
                </button>
                <p className="small muted" style={{ marginTop: 10 }}>
                  You&apos;ll be asked to allow your camera and microphone. Demo: this is a test system with
                  made-up patients.
                </p>
              </form>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
