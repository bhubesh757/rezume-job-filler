// The application journey in the Autofill tab: the job on this page, where you are, and what you've applied to.
import { useState } from "react";
import { FIT_LABEL, type JobFit } from "./jobFit";
import type { ApplicationRecord } from "./tracker";

export interface PageJob { title: string; company: string; url: string; description: string }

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

export function ApplicationsSummary({ list, onRemove }: { list: ApplicationRecord[]; onRemove(id: string): void }) {
  if (!list.length) return null;
  const open = list.filter((a) => a.status === "in_progress").length;
  const sent = list.length - open;
  return (
    <details className="journey-apps">
      <summary><strong>{open} in progress</strong> · {sent} sent</summary>
      <ul>
        {list.slice(0, 30).map((a) => (
          <li key={a.id}>
            <div>
              <a href={a.url} target="_blank" rel="noreferrer">{a.title || "Untitled role"}</a>
              <small>{a.company}{a.resumeName ? ` · ${a.resumeName}` : ""} · {new Date(a.submittedAt ?? a.updatedAt).toLocaleDateString()}</small>
            </div>
            <span className={`journey-status is-${a.status}`}>{a.status === "submitted" ? "Sent" : "In progress"}</span>
            <button type="button" className="autofill-link" aria-label={`Remove ${a.title}`} onClick={() => onRemove(a.id)}>Remove</button>
          </li>
        ))}
      </ul>
    </details>
  );
}
