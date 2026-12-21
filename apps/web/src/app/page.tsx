"use client";

import { useEffect, useState } from "react";
import { api, ApiError, saveSession, readSession, type Me } from "@/lib/api";

interface DemoInfo {
  enabled: boolean;
  password?: string;
  totpSecret?: string;
  accounts?: Array<{ email: string; label: string; description: string }>;
}

type Step =
  | { kind: "password" }
  | { kind: "mfa"; challengeToken: string }
  | { kind: "enroll"; challengeToken: string; secret?: string; uri?: string };

export default function LoginPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [step, setStep] = useState<Step>({ kind: "password" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [demo, setDemo] = useState<DemoInfo>({ enabled: false });
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (readSession()?.token) window.location.replace("/app/");
    if (new URLSearchParams(window.location.search).get("expired"))
      setNotice("Your session ended. Please sign in again.");
    api<DemoInfo>("GET", "/demo")
      .then(setDemo)
      .catch(() => undefined);
  }, []);

  async function finish(token: string, idleSeconds: number) {
    saveSession({ token, ctx: null, idleSeconds });
    const me = await api<Me>("GET", "/auth/me");
    const first = me.contexts[0];
    const facility = first?.roles.find((r) => r.facilityId)?.facilityId ?? null;
    const orgWide = first?.roles.some((r) => r.facilityId === null);
    saveSession({
      token,
      idleSeconds,
      ctx: first
        ? {
            organizationId: first.organizationId,
            organizationName: first.organizationName,
            facilityId: orgWide ? null : facility,
          }
        : { organizationId: null, organizationName: "Platform", facilityId: null },
    });
    window.location.href = "/app/";
  }

  async function submitPassword(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api<{
        status: string;
        challengeToken?: string;
        accessToken?: string;
        idleTimeoutSeconds?: number;
      }>("POST", "/auth/login", { email, password });
      if (r.status === "MFA_REQUIRED") setStep({ kind: "mfa", challengeToken: r.challengeToken! });
      else if (r.status === "MFA_ENROLLMENT_REQUIRED") {
        const en = await api<{ secret: string; otpauthUri: string }>("POST", "/auth/mfa/enroll/start", {
          challengeToken: r.challengeToken,
        });
        setStep({ kind: "enroll", challengeToken: r.challengeToken!, secret: en.secret, uri: en.otpauthUri });
      } else if (r.accessToken) await finish(r.accessToken, r.idleTimeoutSeconds ?? 900);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Sign-in failed");
    } finally {
      setBusy(false);
    }
  }

  async function submitCode(e: React.FormEvent) {
    e.preventDefault();
    if (step.kind === "password") return;
    setBusy(true);
    setError(null);
    try {
      const path = step.kind === "mfa" ? "/auth/mfa/verify" : "/auth/mfa/enroll/confirm";
      const r = await api<{ accessToken: string; idleTimeoutSeconds: number }>("POST", path, {
        challengeToken: step.challengeToken,
        code: code.trim(),
      });
      await finish(r.accessToken, r.idleTimeoutSeconds);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Verification failed");
    } finally {
      setBusy(false);
    }
  }

  async function fillDemoCode() {
    try {
      const r = await api<{ code: string }>("POST", "/demo/totp", { email });
      setCode(r.code);
    } catch {
      setError("Demo codes are only available for the demo accounts.");
    }
  }

  function pickDemo(acc: string) {
    setEmail(acc);
    setPassword(demo.password ?? "");
    setStep({ kind: "password" });
    setError(null);
  }

  return (
    <>
      {demo.enabled && (
        <div className="demo-banner">
          Demo environment with synthetic patients only. Do not enter real patient information.
        </div>
      )}
      <div className="login-wrap">
        <div className="login-hero">
          <div className="row" style={{ marginBottom: 24 }}>
            <span
              style={{
                background: "var(--accent)",
                borderRadius: 8,
                width: 34,
                height: 34,
                display: "grid",
                placeItems: "center",
                fontWeight: 800,
              }}
            >
              C
            </span>
            <b style={{ fontSize: 18 }}>CareGrid EHR</b>
          </div>
          <h1>One record across every location.</h1>
          <p style={{ color: "#cfe3e7", fontSize: 15 }}>
            Built for multi-site groups and telehealth-first practices.
          </p>
          <ul>
            <li>Video, audio-only and chat visits with a waiting room</li>
            <li>AI-drafted SOAP notes that the clinician reviews and signs</li>
            <li>Licensure check for where the patient is right now</li>
            <li>FHIR R4 (US Core) API and electronic case reporting</li>
            <li>HIPAA safeguards: MFA, row-level isolation, tamper-evident audit</li>
          </ul>
        </div>
        <div className="login-form">
          <div className="card">
            <h1>Sign in</h1>
            <p className="muted" style={{ marginBottom: 16 }}>
              Staff accounts use a password and an authenticator code.
            </p>
            {notice && <div className="alert info">{notice}</div>}
            {error && <div className="alert bad">{error}</div>}
            {step.kind === "password" ? (
              <form onSubmit={submitPassword}>
                <div className="field">
                  <label htmlFor="email">Work email</label>
                  <input
                    id="email"
                    type="email"
                    autoComplete="username"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    required
                  />
                </div>
                <div className="field">
                  <label htmlFor="password">Password</label>
                  <input
                    id="password"
                    type="password"
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                  />
                </div>
                <button
                  className="btn primary"
                  style={{ width: "100%", justifyContent: "center" }}
                  disabled={busy}
                >
                  {busy ? "Signing in…" : "Continue"}
                </button>
              </form>
            ) : (
              <form onSubmit={submitCode}>
                {step.kind === "enroll" && (
                  <div className="alert info">
                    Set up two-step verification. Add this key to your authenticator app, then enter the
                    6-digit code.
                    <div className="mono" style={{ marginTop: 6, wordBreak: "break-all" }}>
                      {step.secret}
                    </div>
                  </div>
                )}
                <div className="field">
                  <label htmlFor="code">6-digit code from your authenticator</label>
                  <input
                    id="code"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    pattern="\d{6}"
                    maxLength={6}
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    required
                    autoFocus
                  />
                </div>
                <div className="row">
                  <button
                    className="btn primary"
                    disabled={busy}
                    style={{ flex: 1, justifyContent: "center" }}
                  >
                    {busy ? "Verifying…" : "Verify"}
                  </button>
                  {demo.enabled && step.kind === "mfa" && (
                    <button type="button" className="btn" onClick={fillDemoCode}>
                      Fill demo code
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  className="btn ghost sm"
                  style={{ marginTop: 8 }}
                  onClick={() => {
                    setStep({ kind: "password" });
                    setCode("");
                  }}
                >
                  Back
                </button>
              </form>
            )}
            {demo.enabled && demo.accounts && (
              <div style={{ marginTop: 22 }}>
                <h3>Demo accounts</h3>
                <p className="small muted">
                  Password for all: <span className="mono">{demo.password}</span>. Authenticator key:{" "}
                  <span className="mono">{demo.totpSecret}</span>
                </p>
                <div className="demo-list">
                  {demo.accounts.map((a) => (
                    <button key={a.email} type="button" onClick={() => pickDemo(a.email)}>
                      <b>{a.label}</b>
                      <span>
                        {a.email} · {a.description}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </>
  );
}
