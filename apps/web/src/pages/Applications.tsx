import { useState } from "react";
import { api, errorText } from "../api";
import { OUTCOME_LABEL, type Application, type Outcome } from "../types";
import { fmtDate, ListState, Notice, useLoad } from "../ui";

function Row({ a, onChange, onDelete }: { a: Application; onChange(a: Application): void; onDelete(): void }) {
  const [notes, setNotes] = useState(a.notes ?? "");
  const [editing, setEditing] = useState(false);
  const [msg, setMsg] = useState<string>();
  const patch = (body: Record<string, unknown>) => void api<{ application: Application }>(`/api/me/applications/${a.id}`, { method: "PATCH", body }).then((r) => onChange(r.application)).catch((e) => setMsg(errorText(e)));
  return (
    <tr>
      <td><a href={a.url} target="_blank" rel="noreferrer">{a.title || "Untitled role"}</a><small className="muted block">{a.company}{a.resumeName ? ` · ${a.resumeName}` : ""}</small>
        {editing ? (
          <form className="row" onSubmit={(e) => { e.preventDefault(); patch({ notes: notes.trim() ? notes : null }); setEditing(false); }}>
            <textarea aria-label="Notes" rows={2} maxLength={500} value={notes} onChange={(e) => setNotes(e.currentTarget.value)} />
            <button className="btn btn--small">Save</button>
          </form>
        ) : a.notes && <small className="note">{a.notes}</small>}
        <Notice text={msg} tone="error" />
      </td>
      <td>
        <select aria-label="Status" value={a.status} onChange={(e) => patch({ status: e.currentTarget.value, ...(e.currentTarget.value === "in_progress" ? { outcome: null } : {}) })}>
          <option value="in_progress">In progress</option><option value="submitted">Sent</option>
        </select>
      </td>
      <td>
        <select aria-label="Outcome" disabled={a.status !== "submitted"} value={a.outcome ?? ""} onChange={(e) => patch({ outcome: e.currentTarget.value || null })}>
          <option value="">—</option>
          {(Object.keys(OUTCOME_LABEL) as Outcome[]).map((o) => <option key={o} value={o}>{OUTCOME_LABEL[o]}</option>)}
        </select>
      </td>
      <td>{fmtDate(a.submittedAt ?? a.updatedAt)}</td>
      <td className="actions"><button className="link" onClick={() => { setNotes(a.notes ?? ""); setEditing((v) => !v); }}>Notes</button><button className="link danger" onClick={onDelete}>Remove</button></td>
    </tr>
  );
}

export default function Applications() {
  const { data, setData, error, loading, reload } = useLoad(async () => (await api<{ applications: Application[] }>("/api/me/applications")).applications);
  const [form, setForm] = useState({ url: "", title: "", company: "" });
  const [msg, setMsg] = useState<string>();
  return (
    <>
      <div className="page-head"><div><p className="eyebrow">APPLICATIONS</p><h1>Applications</h1><p className="muted">Track where you've applied and what happened next.</p></div></div>
      <form className="row card" onSubmit={(e) => { e.preventDefault();
        void api<{ application: Application }>("/api/me/applications", { method: "POST", body: form })
          .then((r) => { setData((d) => [r.application, ...(d ?? []).filter((x) => x.id !== r.application.id)]); setForm({ url: "", title: "", company: "" }); }).catch((err) => setMsg(errorText(err))); }}>
        <input aria-label="Posting link" type="url" required placeholder="Posting link" value={form.url} onChange={(e) => setForm({ ...form, url: e.currentTarget.value })} />
        <input aria-label="Role" placeholder="Role" value={form.title} onChange={(e) => setForm({ ...form, title: e.currentTarget.value })} />
        <input aria-label="Company" placeholder="Company" value={form.company} onChange={(e) => setForm({ ...form, company: e.currentTarget.value })} />
        <button className="btn">Track</button>
      </form>
      <Notice text={msg} tone="error" onClose={() => setMsg(undefined)} />
      <ListState loading={loading} error={error} empty={!data?.length} onRetry={() => void reload()} emptyText="No applications yet. Track one above, or import from the extension in Settings.">
        <table className="table">
          <thead><tr><th>Role</th><th>Status</th><th>Outcome</th><th>Date</th><th><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>{data?.map((a) => <Row key={a.id} a={a} onChange={(n) => setData((d) => d?.map((x) => (x.id === n.id ? n : x)))}
            onDelete={() => void api(`/api/me/applications/${a.id}`, { method: "DELETE" }).then(() => setData((d) => d?.filter((x) => x.id !== a.id))).catch((e) => setMsg(errorText(e)))} />)}</tbody>
        </table>
      </ListState>
    </>
  );
}
