import { useEffect, useState, type ChangeEvent } from "react";
import { useAppStore } from "../context";

function readFile(file: File): Promise<{ name: string; type: string; base64: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({ name: file.name, type: file.type || "application/octet-stream", base64: String(reader.result).replace(/^data:[^,]*,/, "") });
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

export function SettingsScreen() {
  const useStore = useAppStore();
  const settings = useStore((s) => s.settings);
  const profile = useStore((s) => s.profile);
  const { loadSettings, saveSettings, login, logout, importProfile, setResume } = useStore.getState();
  const [url, setUrl] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [json, setJson] = useState("");
  useEffect(() => { void loadSettings(); }, [loadSettings]);
  useEffect(() => { if (settings) setUrl(settings.backendUrl); }, [settings]);

  const onResume = async (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (f) await setResume(await readFile(f));
  };
  const allowSite = async () => {
    try { await chrome.permissions.request({ origins: ["https://*/*", "http://127.0.0.1/*"] }); } catch { /* user declined */ }
  };
  return (
    <section aria-labelledby="settings-h">
      <h2 id="settings-h">Settings</h2>
      <form onSubmit={(e) => { e.preventDefault(); void saveSettings({ backendUrl: url }); }}>
        <label htmlFor="af-url">Backend URL</label>
        <input id="af-url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="http://localhost:8000" />
        <button type="submit">Save</button>
      </form>
      <h3>Account</h3>
      {settings?.signedInAs ? (
        <p>Signed in as {settings.signedInAs} <button type="button" className="ghost" onClick={() => void logout()}>Sign out</button></p>
      ) : (
        <form onSubmit={(e) => { e.preventDefault(); void login(email, password).then(() => setPassword("")); }}>
          <label htmlFor="af-email">Email</label>
          <input id="af-email" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />
          <label htmlFor="af-password">Password</label>
          <input id="af-password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          <button type="submit" className="primary">Sign in</button>
        </form>
      )}
      <h3>Profile</h3>
      <p className="muted">{profile ? `Saved profile: ${profile.full_name} <${profile.email}>` : "No profile saved. Paste your CandidateProfile JSON (see docs/CONTRACTS.md)."}</p>
      <label htmlFor="af-profile">Profile JSON</label>
      <textarea id="af-profile" rows={6} value={json} onChange={(e) => setJson(e.target.value)} placeholder='{"full_name": "...", "email": "..."}' />
      <button type="button" disabled={!json.trim()} onClick={() => void importProfile(json)}>Import profile</button>
      <h3>Resume file</h3>
      <label htmlFor="af-resume">Resume (PDF or DOCX)</label>
      <input id="af-resume" type="file" accept=".pdf,.doc,.docx" onChange={(e) => void onResume(e)} />
      <h3>Learned answers</h3>
      <p className="muted">Answers you type before Fill are reused on later forms. Sensitive questions are never kept.</p>
      <button type="button" className="ghost" onClick={() => void useStore.getState().forgetAnswers()}>Forget learned answers</button>
      <h3>Your data</h3>
      <DeleteData onDelete={() => void useStore.getState().deleteAccount()} />
      <h3>Safety</h3>
      <label className="check"><input type="checkbox" checked={Boolean(settings?.killSwitch)} onChange={(e) => void saveSettings({ killSwitch: e.target.checked })} /> Kill switch: never submit anything</label>
      <p><button type="button" className="ghost" onClick={() => void allowSite()}>Allow ApplyForge on job sites (optional)</button></p>
    </section>
  );
}

function DeleteData({ onDelete }: { onDelete: () => void }) {
  const [sure, setSure] = useState(false);
  return sure ? (
    <div className="alert">
      <p>This deletes your account, profile, resumes and application history for good.</p>
      <button type="button" className="warn" onClick={() => { setSure(false); onDelete(); }}>Yes, delete everything</button>{" "}
      <button type="button" onClick={() => setSure(false)}>Keep my data</button>
    </div>
  ) : <button type="button" className="ghost" onClick={() => setSure(true)}>Delete my account and data</button>;
}
