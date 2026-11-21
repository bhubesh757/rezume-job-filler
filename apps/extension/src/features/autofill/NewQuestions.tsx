import { useState } from "react";
import type { NewQuestion } from "./new-questions";
import { validAnswer } from "./new-questions";
import { isDraftBlocked, type DraftBlock } from "./ai";

interface Props {
  questions: NewQuestion[];
  disabled?: boolean;
  /** Persist answers; when fill is true also fill them on the page. */
  onSave: (items: Array<{ fieldId: string; question: string; answer: string }>, fill: boolean) => Promise<void>;
  onGoTo: (fieldId: string) => void;
  /** Optional AI draft for open (text/textarea) questions. The draft only fills the answer box; nothing is saved until the user clicks Save. */
  onDraft?: (q: NewQuestion) => Promise<{ answer: string; note?: string; blockReason?: string }>;
}

export function NewQuestions({ questions, disabled, onSave, onGoTo, onDraft }: Props) {
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [message, setMessage] = useState("");
  const [drafting, setDrafting] = useState<string | undefined>();
  const [aiNotes, setAiNotes] = useState<Record<string, string>>({});
  /** Text in the row before the last AI draft, for "Clear draft". */
  const [previous, setPrevious] = useState<Record<string, string>>({});
  const [blocks, setBlocks] = useState<Record<string, DraftBlock>>({});
  if (!questions.length && !message) return null;

  const blocked = (q: NewQuestion) => isDraftBlocked(blocks[q.fieldId], drafts[q.fieldId] ?? "");
  const item = (q: NewQuestion) => {
    if (blocked(q)) return undefined;
    const answer = validAnswer(q, drafts[q.fieldId] ?? "");
    return answer ? { fieldId: q.fieldId, question: q.question, answer } : undefined;
  };
  async function save(list: NewQuestion[], fill: boolean) {
    const items = list.flatMap((q) => { const i = item(q); return i ? [i] : []; });
    if (!items.length) { setMessage(list.some(blocked) ? "Edit the AI draft first; it has a warning." : "Type or choose an answer first; empty answers are never saved."); return; }
    setMessage("");
    await onSave(items, fill);
    setDrafts((d) => { const n = { ...d }; for (const i of items) delete n[i.fieldId]; return n; });
    setPrevious((p) => { const n = { ...p }; for (const i of items) delete n[i.fieldId]; return n; });
  }
  const answered = questions.filter((q) => item(q));

  async function draft(q: NewQuestion) {
    if (!onDraft) return;
    setDrafting(q.fieldId);
    setAiNotes((n) => ({ ...n, [q.fieldId]: "Drafting from your profile…" }));
    try {
      const result = await onDraft(q);
      if (result.answer) {
        if (!(q.fieldId in previous)) setPrevious((p) => ({ ...p, [q.fieldId]: drafts[q.fieldId] ?? "" }));
        setDrafts((d) => ({ ...d, [q.fieldId]: result.answer }));
        setBlocks((b) => { const n = { ...b }; if (result.blockReason) n[q.fieldId] = { text: result.answer, reason: result.blockReason }; else delete n[q.fieldId]; return n; });
      }
      setAiNotes((n) => ({ ...n, [q.fieldId]: result.note ?? "" }));
    } finally { setDrafting(undefined); }
  }

  function clearDraft(q: NewQuestion) {
    setDrafts((d) => ({ ...d, [q.fieldId]: previous[q.fieldId] ?? "" }));
    setPrevious((p) => { const n = { ...p }; delete n[q.fieldId]; return n; });
    setBlocks((b) => { const n = { ...b }; delete n[q.fieldId]; return n; });
    setAiNotes((n) => { const x = { ...n }; delete x[q.fieldId]; return x; });
  }

  return (
    <section className="autofill-new" aria-labelledby="autofill-new-heading">
      <h3 id="autofill-new-heading">New questions on this page ({questions.length})</h3>
      <p className="autofill-reason">Answer once and it is remembered in this browser, then suggested on similar questions anywhere.</p>
      <p className="autofill-new__error" role="status" aria-live="polite">{message}</p>
      <ul>
        {questions.map((q) => {
          const id = `rjf-new-${q.fieldId}`;
          const value = drafts[q.fieldId] ?? "";
          const set = (v: string) => setDrafts((d) => ({ ...d, [q.fieldId]: v }));
          const isBlocked = blocked(q);
          const blockId = `${id}-block`;
          return (
            <li key={q.fieldId} className="autofill-new__row">
              <label htmlFor={id}>{q.question}{q.required && <em>Required</em>}</label>
              {q.kind === "choice"
                ? <select id={id} className="autofill-value" value={value} onChange={(e) => set(e.currentTarget.value)}>
                    <option value="">Choose an answer…</option>
                    {q.options.map((o) => <option key={o} value={o}>{o}</option>)}
                  </select>
                : q.kind === "textarea"
                  ? <textarea id={id} className="autofill-value" rows={3} value={value} aria-invalid={isBlocked || undefined} aria-describedby={isBlocked ? blockId : undefined} onChange={(e) => set(e.currentTarget.value)} />
                  : <input id={id} className="autofill-value" type="text" autoComplete="off" value={value} aria-invalid={isBlocked || undefined} aria-describedby={isBlocked ? blockId : undefined} onChange={(e) => set(e.currentTarget.value)} />}
              <div className="autofill-new__actions">
                <button type="button" className="autofill-button autofill-button--small autofill-button--primary" disabled={disabled || !value.trim() || isBlocked} aria-describedby={isBlocked ? blockId : undefined} onClick={() => void save([q], true)}>Save &amp; fill</button>
                <button type="button" className="autofill-button autofill-button--small" disabled={disabled || !value.trim() || isBlocked} aria-describedby={isBlocked ? blockId : undefined} onClick={() => void save([q], false)}>Save only</button>
                {onDraft && q.kind !== "choice" && <button type="button" className="autofill-button autofill-button--small" disabled={disabled || drafting !== undefined} onClick={() => void draft(q)} aria-label={`Draft with AI: ${q.question}`}>{drafting === q.fieldId ? "Drafting…" : "Draft with AI"}</button>}
                {onDraft && q.fieldId in previous && <button type="button" className="autofill-button autofill-button--small autofill-button--quiet" disabled={disabled || drafting !== undefined} onClick={() => clearDraft(q)} aria-label={`Clear AI draft: ${q.question}`}>Clear draft</button>}
                <button type="button" className="autofill-link" onClick={() => onGoTo(q.fieldId)} aria-label={`Go to field: ${q.question}`}>Go to field</button>
              </div>
              {aiNotes[q.fieldId] && <p className="autofill-reason" role="status">{aiNotes[q.fieldId]}</p>}
              {isBlocked && <p id={blockId} className="autofill-new__error" role="alert">{blocks[q.fieldId].reason}</p>}
            </li>
          );
        })}
      </ul>
      {questions.length > 1 && <button type="button" className="autofill-button autofill-button--quiet" disabled={disabled || !answered.length} onClick={() => void save(answered, false)}>Save all answered ({answered.length})</button>}
    </section>
  );
}
