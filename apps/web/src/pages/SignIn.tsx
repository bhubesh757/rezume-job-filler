import { useState } from "react";
import { api, errorText } from "../api";
import type { AccountConfig } from "../types";
import { Notice } from "../ui";

const OAUTH_ERRORS: Record<string, string> = {
  expired: "That sign-in took too long or was opened in another browser. Try again.",
  failed: "The sign-in provider didn't confirm who you are. Try again.",
  no_verified_email: "That account has no verified email address.",
  not_allowed: "That email address isn't allowed to sign in here.",
  unavailable: "That sign-in method isn't set up.",
};

export default function SignIn({ config, onSignedIn }: { config: AccountConfig; onSignedIn(): void }) {
  const urlError = new URLSearchParams(window.location.search).get("signin");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [token, setToken] = useState("");
  const [step, setStep] = useState<"email" | "code">("email");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; tone: "info" | "error" }>(urlError ? { text: OAUTH_ERRORS[urlError] ?? "Sign-in failed. Try again.", tone: "error" } : { text: "", tone: "info" });

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    try { await fn(); } catch (e) { setNotice({ text: errorText(e), tone: "error" }); } finally { setBusy(false); }
  }

  if (config.available === false) {
    return (
      <main className="centered"><div className="card">
        <h1>Rezume</h1>
        <p>{config.reason}</p>
        <p className="muted">The owner needs to set DATABASE_URL, SESSION_SECRET, ALLOWED_EMAILS and PUBLIC_URL on the server.</p>
      </div></main>
    );
  }
  const { methods } = config;
  return (
    <main className="centered">
      <div className="card signin">
        <h1><span className="brand__mark" aria-hidden="true">R</span> Sign in to Rezume</h1>
        <p className="muted">Your résumés, answers, applications and job feed, in one place.</p>
        <Notice text={notice.text} tone={notice.tone} />

        {methods.email && (step === "email" ? (
          <form onSubmit={(e) => { e.preventDefault(); void run(async () => {
            const r = await api<{ message: string }>("/api/account/email/start", { method: "POST", body: { email } });
            setNotice({ text: r.message, tone: "info" }); setStep("code");
          }); }}>
            <label>Email<input type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.currentTarget.value)} /></label>
            <button className="btn btn--primary" disabled={busy}>Email me a code</button>
          </form>
        ) : (
          <form onSubmit={(e) => { e.preventDefault(); void run(async () => {
            await api("/api/account/email/verify", { method: "POST", body: { email, code } });
            onSignedIn();
          }); }}>
            <label>6-digit code<input inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} required value={code} onChange={(e) => setCode(e.currentTarget.value.replace(/\D/g, ""))} /></label>
            <button className="btn btn--primary" disabled={busy}>Sign in</button>
            <button type="button" className="link" onClick={() => { setStep("email"); setCode(""); }}>Use a different email</button>
          </form>
        ))}

        {methods.oauth.length > 0 && (
          <div className="oauth">
            {methods.oauth.map((p) => <a key={p.id} className="btn btn--quiet" href={`/api/account/oauth/${p.id}/start`}>Continue with {p.label}</a>)}
          </div>
        )}

        {methods.accessToken && (
          <details className="token">
            <summary>Owner: sign in with the API access token</summary>
            <form onSubmit={(e) => { e.preventDefault(); void run(async () => {
              await api("/api/account/token", { method: "POST", body: { accessToken: token } });
              onSignedIn();
            }); }}>
              <label>Access token<input type="password" autoComplete="current-password" required value={token} onChange={(e) => setToken(e.currentTarget.value)} /></label>
              <button className="btn" disabled={busy}>Sign in</button>
            </form>
          </details>
        )}
        {!methods.email && !methods.accessToken && !methods.oauth.length && <p>No sign-in method is set up on this server yet.</p>}
      </div>
    </main>
  );
}
