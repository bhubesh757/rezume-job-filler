import { useState } from "react";
import { api, errorText } from "../api";
import type { ResumeProfile, ResumeSummary } from "../types";
import { fmtDate, go, ListState, Notice, useLoad } from "../ui";

export function emptyProfile(name = ""): ResumeProfile {
  return { schemaVersion: 1, id: crypto.randomUUID(), updatedAt: new Date().toISOString(), contact: { fullName: name, links: [] }, skills: [], experience: [], education: [], certifications: [], projects: [], customSections: [] };
}

export default function Resumes() {
  const { data, setData, error, loading, reload } = useLoad(async () => (await api<{ resumes: ResumeSummary[] }>("/api/me/resumes")).resumes);
  const [label, setLabel] = useState("");
  const [msg, setMsg] = useState<string>();
  const [confirmDelete, setConfirmDelete] = useState<string>();
  const [showArchived, setShowArchived] = useState(false);

  const act = (fn: () => Promise<unknown>) => void fn().then(() => reload()).catch((e) => setMsg(errorText(e)));
  const list = (data ?? []).filter((r) => showArchived || !r.archivedAt);
  const byId = new Map((data ?? []).map((r) => [r.id, r]));

  return (
    <>
      <div className="page-head"><div><p className="eyebrow">RÉSUMÉS</p><h1>Your résumés</h1><p className="muted">Base résumés and the tailored copies made from them. Every save is versioned.</p></div></div>
      <Notice text={msg} tone="error" onClose={() => setMsg(undefined)} />
      <form className="row card" onSubmit={(e) => { e.preventDefault();
        void api<{ resume: ResumeSummary }>("/api/me/resumes", { method: "POST", body: { label: label.trim(), profile: emptyProfile() } })
          .then((r) => go(`/resumes/${r.resume.id}`)).catch((err) => setMsg(errorText(err))); }}>
        <input aria-label="New résumé name" required maxLength={120} placeholder="Name, e.g. Backend – 2026" value={label} onChange={(e) => setLabel(e.currentTarget.value)} />
        <button className="btn">New résumé</button>
        <span className="muted">or import everything from the extension in <a href="#/settings">Settings</a>.</span>
      </form>
      <label className="check"><input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.currentTarget.checked)} /> Show archived</label>
      <ListState loading={loading} error={error} empty={!list.length} onRetry={() => void reload()} emptyText="No résumés yet.">
        <table className="table">
          <thead><tr><th>Name</th><th>Made for</th><th>Version</th><th>Updated</th><th><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>
            {list.map((r) => (
              <tr key={r.id} className={r.archivedAt ? "is-archived" : ""}>
                <td><a href={`#/resumes/${r.id}`}>{r.label}</a>{r.tailoredFrom && <small className="muted"> · tailored from {byId.get(r.tailoredFrom)?.label ?? "a deleted résumé"}</small>}</td>
                <td>{[r.jobTitle, r.jobCompany].filter(Boolean).join(" at ") || <span className="muted">—</span>}</td>
                <td>v{r.version}</td>
                <td>{fmtDate(r.updatedAt)}</td>
                <td className="actions">
                  <button className="link" onClick={() => act(() => api(`/api/me/resumes/${r.id}/duplicate`, { method: "POST" }))}>Duplicate</button>
                  <button className="link" onClick={() => act(() => api(`/api/me/resumes/${r.id}/archive`, { method: "POST", body: { archived: !r.archivedAt } }))}>{r.archivedAt ? "Unarchive" : "Archive"}</button>
                  {confirmDelete === r.id
                    ? <><button className="link danger" onClick={() => { setConfirmDelete(undefined); act(async () => { await api(`/api/me/resumes/${r.id}`, { method: "DELETE" }); setData((d) => d?.filter((x) => x.id !== r.id)); }); }}>Confirm delete</button><button className="link" onClick={() => setConfirmDelete(undefined)}>Keep</button></>
                    : <button className="link" onClick={() => setConfirmDelete(r.id)}>Delete</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </ListState>
    </>
  );
}
