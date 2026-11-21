import { useState } from "react";
import { api, errorText } from "../api";
import type { User } from "../types";
import { Notice } from "../ui";

/** Drops uploaded file bytes from an extension backup: the server only needs the structured data. */
export function stripBackupFiles(backup: unknown): unknown {
  const b = backup as { data?: Record<string, unknown> };
  const lib = b?.data?.["rezume.library.v1"] as { versions?: Array<Record<string, unknown>> } | undefined;
  if (!lib?.versions) return backup;
  return { ...b, data: { ...b.data, "rezume.library.v1": { ...lib, versions: lib.versions.map(({ file: _file, ats: _ats, ...rest }) => rest) } } };
}

export default function Settings({ user, onSignedOut }: { user: User; onSignedOut(): void }) {
  const [msg, setMsg] = useState<{ text: string; tone: "ok" | "error" | "info" }>();
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);

  async function importFile(file?: File) {
    if (!file) return;
    setBusy(true); setMsg({ text: "Importing…", tone: "info" });
    try {
      const parsed = JSON.parse(await file.text()) as unknown;
      const r = await api<{ imported: { resumes: number; answers: number; applications: number; skipped: number } }>("/api/me/import", { method: "POST", body: stripBackupFiles(parsed), timeoutMs: 60_000 });
      const i = r.imported;
      setMsg({ text: `Imported ${i.resumes} résumé${i.resumes === 1 ? "" : "s"}, ${i.answers} answer${i.answers === 1 ? "" : "s"} and ${i.applications} application${i.applications === 1 ? "" : "s"}${i.skipped ? ` (${i.skipped} skipped: duplicates or unreadable)` : ""}.`, tone: "ok" });
    } catch (e) {
      setMsg({ text: e instanceof SyntaxError ? "That file isn't valid JSON." : errorText(e), tone: "error" });
    } finally { setBusy(false); }
  }

  return (
    <>
      <div className="page-head"><div><p className="eyebrow">SETTINGS</p><h1>Account and data</h1></div></div>
      <Notice text={msg?.text} tone={msg?.tone} onClose={() => setMsg(undefined)} />
      <div className="grid">
        <section className="card stack">
          <h2>Account</h2>
          <p>Signed in as <strong>{user.email}</strong></p>
          <button className="btn btn--quiet" onClick={() => void api("/api/account/sign-out", { method: "POST" }).finally(onSignedOut)}>Sign out</button>
        </section>
        <section className="card stack">
          <h2>Import from the extension</h2>
          <p className="muted">In the extension's workspace, find <em>My data</em> at the bottom of the sidebar, choose <em>Download a backup (JSON)</em>, then pick that file here. Résumés, saved answers and applications are added; existing ones are kept. Uploaded files stay in the extension.</p>
          <label className="btn upload">{busy ? "Importing…" : "Choose backup file"}<input type="file" accept="application/json,.json" disabled={busy} onChange={(e) => { void importFile(e.currentTarget.files?.[0]); e.currentTarget.value = ""; }} /></label>
        </section>
        <section className="card stack">
          <h2>Export</h2>
          <p className="muted">Everything stored for your account, as one JSON file.</p>
          <a className="btn btn--quiet" href="/api/me/export" download>Download my data</a>
        </section>
        <section className="card stack danger-zone">
          <h2>Delete account</h2>
          <p className="muted">Deletes your account and every résumé, answer, application and job preference stored for it. This can't be undone.</p>
          <label>Type DELETE to confirm<input value={confirm} onChange={(e) => setConfirm(e.currentTarget.value)} /></label>
          <button className="btn btn--danger" disabled={confirm !== "DELETE"} onClick={() => void api("/api/me", { method: "DELETE" }).then(onSignedOut).catch((e) => setMsg({ text: errorText(e), tone: "error" }))}>Delete my account</button>
        </section>
      </div>
    </>
  );
}
