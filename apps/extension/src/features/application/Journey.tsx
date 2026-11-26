// The application journey in the Autofill tab: the job on this page, where you are, and what you've applied to.
import { useState } from "react";
import { FIT_LABEL, type JobFit } from "./jobFit";
import { applicationStats, applicationsToCsv, NOTES_MAX, OUTCOME_LABEL, type ApplicationOutcome, type ApplicationRecord } from "./tracker";

export interface PageJob { title: string; company: string; url: string; description: string; /** From portal captures (JobCapture) when the page gives one. */ location?: string }

export function JobCard({ job, fit, busy, onRead, onUseForTailoring }: {
  job?: PageJob; fit?: JobFit; busy: boolean; onRead(): void; onUseForTailoring?(): void;
}) {
  const [showAll, setShowAll] = useState(false);
  if (!job) {
    return (
      <div className="journey-job journey-job--empty">
        <p><strong>Applying somewhere?</strong> Read the job on this page to see how your profile lines up. It stays in this browser.</p>
        <button type="button" className="autofill-button autofill-button--small" onClick={onRead} disabled={busy}>Read this job</button>
      </div>
    );
  }
  const chips = showAll ? fit?.matched ?? [] : (fit?.matched ?? []).slice(0, 6);
  return (
    <article className="journey-job" aria-label="Job on this page">
      <div className="journey-job__head">
        <span className="journey-job__mark" aria-hidden="true">{(job.company || job.title || "?").slice(0, 1).toUpperCase()}</span>
        <div>
          <h3>{job.title || "Untitled role"}</h3>
          <p>{job.company || new URL(job.url).hostname}</p>
        </div>
        {fit && <span className={`journey-fit is-${fit.level}`}>{FIT_LABEL[fit.level]}</span>}
      </div>
      {fit && fit.total > 0 && (
        <>
          <p className="journey-job__score">Your profile shows <strong>{fit.matched.length} of {fit.total}</strong> skills this post names.</p>
          {chips.length > 0 && <ul className="journey-chips" aria-label="Skills you have">{chips.map((s) => <li key={s}>{s}</li>)}</ul>}
          {fit.matched.length > 6 && <button type="button" className="autofill-link" onClick={() => setShowAll((v) => !v)}>{showAll ? "Show fewer" : `+${fit.matched.length - 6} more`}</button>}
          {fit.missing.length > 0 && <p className="journey-job__gap">Not in your profile yet: {fit.missing.slice(0, 8).join(", ")}{fit.missing.length > 8 ? "…" : ""}. Only add them if they’re true.</p>}
        </>
      )}
      <div className="journey-job__actions">
        {onUseForTailoring && <button type="button" className="autofill-button autofill-button--small" onClick={onUseForTailoring} disabled={busy}>Use for tailoring</button>}
        <button type="button" className="autofill-link" onClick={onRead} disabled={busy}>Read again</button>
      </div>
    </article>
  );
}

export type StepState = "todo" | "now" | "done";
export function StepBar({ steps }: { steps: Array<{ id: string; label: string; state: StepState }> }) {
  return (
    <ol className="journey-steps" aria-label="Application steps">
      {steps.map((s, i) => (
        <li key={s.id} className={`is-${s.state}`} aria-current={s.state === "now" ? "step" : undefined}>
          <span aria-hidden="true">{s.state === "done" ? "✓" : i + 1}</span>{s.label}
        </li>
      ))}
    </ol>
  );
}

export function SentWatch({ state, onStop }: { state: "watching" | "sent" | "idle"; onStop(): void }) {
  if (state === "idle") return null;
  return state === "sent"
    ? <div className="journey-sent" role="status"><strong>Application sent.</strong> The site confirmed it. It’s marked as sent in your applications.</div>
    : (
      <div className="journey-watch" role="status">
        <span className="journey-pulse" aria-hidden="true" />
        <div><strong>Your move: submit it on the site.</strong><small>When you do, I’ll watch for the confirmation and log it. I never press Submit for you.</small></div>
        <button type="button" className="autofill-link" onClick={onStop}>Stop watching</button>
      </div>
    );
}

function downloadText(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url; a.download = name; a.rel = "noopener";
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function ApplicationRow({ a, onRemove, onOutcome, onNotes }: {
  a: ApplicationRecord; onRemove(id: string): void; onOutcome(id: string, outcome: ApplicationOutcome | undefined): void; onNotes(id: string, notes: string): void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(a.notes ?? "");
  const sent = a.status === "submitted";
  return (
    <li>
      <div>
        <a href={a.url} target="_blank" rel="noreferrer">{a.title || "Untitled role"}</a>
        <small>
          {a.company}{a.resumeName ? ` · ${a.resumeName}` : ""} · {new Date(a.submittedAt ?? a.updatedAt).toLocaleDateString()}
          {a.leftForYou ? ` · ${a.leftForYou} left for you` : ""}
        </small>
        {a.notes && !editing && <small className="journey-note">{a.notes}</small>}
      </div>
      {sent ? (
        <select aria-label={`Outcome for ${a.title || "this application"}`} className={`journey-status is-${a.outcome ?? "submitted"}`} value={a.outcome ?? ""}
          onChange={(e) => onOutcome(a.id, (e.currentTarget.value || undefined) as ApplicationOutcome | undefined)}>
          <option value="">Sent</option>
          {(Object.keys(OUTCOME_LABEL) as ApplicationOutcome[]).map((o) => <option key={o} value={o}>{OUTCOME_LABEL[o]}</option>)}
        </select>
      ) : <span className="journey-status is-in_progress">In progress</span>}
      <span className="journey-row-actions">
        <button type="button" className="autofill-link" aria-expanded={editing} aria-label={`Notes for ${a.title}`} onClick={() => { setDraft(a.notes ?? ""); setEditing((v) => !v); }}>Notes</button>
        <button type="button" className="autofill-link" aria-label={`Remove ${a.title}`} onClick={() => onRemove(a.id)}>Remove</button>
      </span>
      {editing && (
        <form className="journey-notes" onSubmit={(e) => { e.preventDefault(); onNotes(a.id, draft); setEditing(false); }}>
          <textarea aria-label={`Notes for ${a.title}`} maxLength={NOTES_MAX} rows={2} value={draft} placeholder="Recruiter name, next step, follow-up date…" onChange={(e) => setDraft(e.currentTarget.value)} />
          <button type="submit" className="autofill-button autofill-button--small">Save</button>
          <button type="button" className="autofill-link" onClick={() => setEditing(false)}>Cancel</button>
        </form>
      )}
    </li>
  );
}

export function ApplicationsSummary({ list, onRemove, onOutcome, onNotes }: {
  list: ApplicationRecord[]; onRemove(id: string): void; onOutcome(id: string, outcome: ApplicationOutcome | undefined): void; onNotes(id: string, notes: string): void;
}) {
  const [filter, setFilter] = useState<"all" | "in_progress" | "awaiting" | "heard">("all");
  if (!list.length) return null;
  const stats = applicationStats(list);
  const shown = list.filter((a) => filter === "all" ? true
    : filter === "in_progress" ? a.status === "in_progress"
    : filter === "awaiting" ? a.status === "submitted" && !a.outcome
    : a.status === "submitted" && a.outcome && a.outcome !== "no_response");
  return (
    <details className="journey-apps" id="rjf-applications">
      <summary><strong>{stats.inProgress} in progress</strong> · {stats.sent} sent{stats.heardBack ? ` · ${stats.heardBack} heard back` : ""}{stats.interviewing ? ` · ${stats.interviewing} interviewing` : ""}</summary>
      <div className="journey-apps__bar">
        <label>Show <select value={filter} onChange={(e) => setFilter(e.currentTarget.value as typeof filter)}>
          <option value="all">All ({stats.total})</option>
          <option value="in_progress">In progress ({stats.inProgress})</option>
          <option value="awaiting">Waiting to hear ({stats.awaiting})</option>
          <option value="heard">Heard back ({stats.heardBack})</option>
        </select></label>
        <button type="button" className="autofill-link" onClick={() => downloadText(`applications-${new Date().toISOString().slice(0, 10)}.csv`, applicationsToCsv(list), "text/csv;charset=utf-8")}>Download CSV</button>
      </div>
      {shown.length ? (
        <ul>{shown.slice(0, 50).map((a) => <ApplicationRow key={a.id} a={a} onRemove={onRemove} onOutcome={onOutcome} onNotes={onNotes} />)}</ul>
      ) : <p className="journey-apps__empty">Nothing here yet.</p>}
    </details>
  );
}
