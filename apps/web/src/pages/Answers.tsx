import { useState } from "react";
import { api, errorText } from "../api";
import type { Answer } from "../types";
import { ListState, Notice, useLoad } from "../ui";

function AnswerRow({ a, onSaved, onDeleted }: { a: Answer; onSaved(a: Answer): void; onDeleted(): void }) {
  const [q, setQ] = useState(a.question);
  const [v, setV] = useState(a.answer);
  const [msg, setMsg] = useState<string>();
  const dirty = q !== a.question || v !== a.answer;
  return (
    <li className="answer">
      <input aria-label="Question" value={q} maxLength={200} onChange={(e) => setQ(e.currentTarget.value)} />
      <textarea aria-label={`Answer to ${a.question}`} rows={2} value={v} maxLength={4000} onChange={(e) => setV(e.currentTarget.value)} />
      <div className="row">
        <button className="btn btn--small" disabled={!dirty} onClick={() => void api<{ answer: Answer }>(`/api/me/answers/${a.id}`, { method: "PUT", body: { question: q, answer: v } }).then((r) => onSaved(r.answer)).catch((e) => setMsg(errorText(e)))}>Save</button>
        <button className="link danger" onClick={() => void api(`/api/me/answers/${a.id}`, { method: "DELETE" }).then(onDeleted).catch((e) => setMsg(errorText(e)))}>Delete</button>
      </div>
      <Notice text={msg} tone="error" />
    </li>
  );
}

export default function Answers() {
  const { data, setData, error, loading, reload } = useLoad(async () => (await api<{ answers: Answer[] }>("/api/me/answers")).answers);
  const [q, setQ] = useState("");
  const [v, setV] = useState("");
  const [msg, setMsg] = useState<string>();
  return (
    <>
      <div className="page-head"><div><p className="eyebrow">ANSWERS</p><h1>Saved answers</h1>
        <p className="muted">Answers to questions application forms ask again and again. Sensitive questions (race, gender, disability, veteran status, salary history) are never filled automatically; answer those on the form yourself.</p></div></div>
      <form className="card stack" onSubmit={(e) => { e.preventDefault();
        void api<{ answer: Answer }>("/api/me/answers", { method: "POST", body: { question: q, answer: v } })
          .then((r) => { setData((d) => [...(d ?? []), r.answer].sort((x, y) => x.question.localeCompare(y.question))); setQ(""); setV(""); }).catch((err) => setMsg(errorText(err))); }}>
        <h2>Add an answer</h2>
        <label>Question<input required maxLength={200} placeholder="What is your notice period?" value={q} onChange={(e) => setQ(e.currentTarget.value)} /></label>
        <label>Answer<textarea required maxLength={4000} rows={2} value={v} onChange={(e) => setV(e.currentTarget.value)} /></label>
        <button className="btn">Add</button>
        <Notice text={msg} tone="error" onClose={() => setMsg(undefined)} />
      </form>
      <ListState loading={loading} error={error} empty={!data?.length} onRetry={() => void reload()} emptyText="No saved answers yet.">
        <ul className="answers">{data?.map((a) => <AnswerRow key={a.id} a={a} onSaved={(n) => setData((d) => d?.map((x) => (x.id === a.id ? { ...x, ...n } : x)))} onDeleted={() => setData((d) => d?.filter((x) => x.id !== a.id))} />)}</ul>
      </ListState>
    </>
  );
}
