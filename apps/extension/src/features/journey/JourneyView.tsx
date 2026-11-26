// Journey-first side panel pieces (#15, #14, #6, #8, #13, #12, #11, #3). Presentational: state comes from journeyReducer.
import type { ReactNode } from "react";
import { FIT_LABEL, type JobFit } from "../application/jobFit";
import type { ApplicationRecord } from "../application/tracker";
import type { StoredResumeFile } from "../library/types";
import type { JourneyStage, QuestionCell, TailorDecision } from "./contracts";
import { appliedTodayText, plural, resumeDownload, type CompletionStats, type RecapItem } from "./completion";
import { primaryAction, STAGE_COPY, stageProgress, stepCounter, type JourneyState, type PrimaryActionId } from "./journeyState";
import { cellAriaLabel, gridCounts, gridSpokenSummary, gridSummary, STATE_META } from "./questionGrid";
import { reviewReason, reviewView } from "./reviewFlow";
import { tailorGateCopy } from "./tailorGate";
import "./journey.css";

/** #14: step counter + stage progress bar. Motion is CSS-only and off under prefers-reduced-motion. */
export function StepIndicator({ stage }: { stage: JourneyStage }) {
  const pct = Math.round(stageProgress(stage) * 100);
  return (
    <div className="jr-steps">
      <span className="jr-steps__count">{stepCounter(stage)}</span>
      <div className="jr-steps__bar" role="progressbar" aria-label="Application progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-valuetext={`${stepCounter(stage)}: ${STAGE_COPY[stage].title}`}>
        <i style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

export interface JourneyJobCardProps {
  job?: { title: string; company: string; url: string };
  fit?: JobFit;
  resumeName?: string;
  countryLine?: string;
}

/** Job card at the top: title, company, fit, which résumé goes in, which country's answers are used. */
export function JourneyJobCard({ job, fit, resumeName, countryLine }: JourneyJobCardProps) {
  if (!job) return null;
  let host = "";
  try { host = new URL(job.url).hostname; } catch { host = ""; }
  return (
    <article className="jr-job" aria-label="This job">
      <span className="jr-job__mark" aria-hidden="true">{(job.company || job.title || "?").slice(0, 1).toUpperCase()}</span>
      <div className="jr-job__text">
        <h3>{job.title || "Untitled role"}</h3>
        <p>{job.company || host}</p>
      </div>
      {fit && <span className={`jr-fit is-${fit.level}`}>{FIT_LABEL[fit.level]}{fit.total > 0 ? ` · ${fit.matched.length}/${fit.total}` : ""}</span>}
      <dl className="jr-job__facts">
        <div><dt>Résumé</dt><dd>{resumeName || "Not chosen yet"}</dd></div>
        <div><dt>Country</dt><dd>{countryLine || "Country not stated"}</dd></div>
      </dl>
    </article>
  );
}

/** One live status card for the current stage, with the single primary action. */
export function StatusCard({ state, readyToFill, busy, line, hidePrimary, onAction, children }: {
  state: JourneyState; readyToFill?: number; busy?: boolean; line?: string;
  /** When a child card owns the next action (the review queue's "Go to field"), so there is only one. */
  hidePrimary?: boolean;
  onAction(id: PrimaryActionId): void; children?: ReactNode;
}) {
  const copy = STAGE_COPY[state.stage];
  const action = primaryAction(state, { readyToFill });
  const working = state.stage === "fill" || state.stage === "read" && busy;
  return (
    <section className={`jr-status is-${state.stage}`} aria-labelledby="jr-status-title">
      <div className="jr-status__head">
        {working && <span className="jr-pulse" aria-hidden="true" />}
        <div>
          <h2 id="jr-status-title">{copy.title}</h2>
          <p role="status" aria-live="polite">{line || copy.detail}</p>
        </div>
      </div>
      {children}
      {!hidePrimary && <div className="jr-status__actions">
        <button type="button" className={`jr-primary${action.id === "stop" ? " is-stop" : ""}`} disabled={busy && action.id !== "stop"} onClick={() => onAction(action.id)}>{action.label}</button>
      </div>}
    </section>
  );
}

/** #3: tailor gate. */
export function TailorGateCard({ decision, onTailor, onSkip }: { decision: TailorDecision; onTailor(): void; onSkip(): void }) {
  const copy = tailorGateCopy(decision);
  return (
    <div className={`jr-gate ${decision.tailor ? "is-gaps" : "is-fits"}`}>
      <strong>{copy.headline}</strong>
      <p>{copy.detail}</p>
      {decision.tailor && (
        <div className="jr-gate__actions">
          <button type="button" className="jr-secondary" onClick={onTailor}>{copy.primary}</button>
          <button type="button" className="jr-link" onClick={onSkip}>{copy.secondary}</button>
        </div>
      )}
    </div>
  );
}

/** #6: one cell per question, live. */
export function QuestionGrid({ cells, elapsedMs }: { cells: QuestionCell[]; elapsedMs?: number }) {
  if (!cells.length) return null;
  const c = gridCounts(cells);
  return (
    <div className="jr-grid">
      <div className="jr-grid__head">
        <strong>{gridSummary(cells, elapsedMs)}</strong>
        {(c.needsYou > 0 || c.toCheck > 0) && <span>{c.needsYou ? `${c.needsYou} for you` : ""}{c.needsYou && c.toCheck ? " · " : ""}{c.toCheck ? `${c.toCheck} to check` : ""}</span>}
      </div>
      <ol className="jr-grid__cells" aria-label="Questions on this page">
        {cells.map((cell, i) => (
          <li key={cell.fieldId} className={`jr-cell is-${cell.state} tone-${STATE_META[cell.state].tone}`} aria-label={cellAriaLabel(cell, i)} title={`${cell.question}: ${STATE_META[cell.state].label}`}>
            <span aria-hidden="true">{STATE_META[cell.state].icon}</span>
          </li>
        ))}
      </ol>
      <p className="sr-only" aria-live="polite">{gridSpokenSummary(cells, elapsedMs)}</p>
      <ul className="jr-grid__legend" aria-hidden="true">
        {(["filled", "ai", "check", "required", "file"] as const).filter((s) => cells.some((x) => x.state === s)).map((s) => (
          <li key={s} className={`tone-${STATE_META[s].tone}`}><i>{STATE_META[s].icon}</i>{STATE_META[s].label}</li>
        ))}
      </ul>
    </div>
  );
}

/** #8: one at a time. Auto-advances because the view is derived from the cells. */
export function ReviewQueueCard({ cells, skipped, onGoTo, onSkip, onStop }: {
  cells: QuestionCell[]; skipped: string[]; onGoTo(cell: QuestionCell, remaining: number): void; onSkip(cell: QuestionCell): void; onStop(): void;
}) {
  const view = reviewView(cells, skipped);
  if (!view.current) return null;
  const cur = view.current;
  return (
    <div className="jr-review" aria-label="Review queue">
      <p className="jr-review__line">
        <strong className="jr-review__count">{view.remaining} left</strong> · Next: <strong>{cur.question}</strong> · <span className="jr-review__why">{reviewReason(cur)}</span>
      </p>
      <div className="jr-review__actions">
        <button type="button" className="jr-primary" onClick={() => onGoTo(cur, view.remaining)}>Go to field</button>
        <button type="button" className="jr-link" onClick={() => onSkip(cur)}>Skip</button>
        <button type="button" className="jr-link" onClick={onStop}>Stop here</button>
      </div>
    </div>
  );
}

/** #11: the exact file, for attaching by hand when the site blocked automatic upload. */
export function ResumeFallback({ file, onDownload }: { file: Pick<StoredResumeFile, "fileName" | "mimeType">; onDownload(): void }) {
  const d = resumeDownload(file);
  return (
    <div className="jr-fallback" role="status">
      <p>The site didn’t take the file automatically. Attach <strong>{d.fileName}</strong> yourself.</p>
      <button type="button" className="jr-secondary" onClick={onDownload}>{d.label}</button>
    </div>
  );
}

/** #12: shown while watching for the site's confirmation. */
export function SentMyselfBar({ onSent, onStop }: { onSent(): void; onStop(): void }) {
  return (
    <div className="jr-watch" role="status">
      <span className="jr-pulse" aria-hidden="true" />
      <p>Watching for the site’s confirmation. Already sent it?</p>
      <button type="button" className="jr-secondary" onClick={onSent}>I sent it myself</button>
      <button type="button" className="jr-link" onClick={onStop}>Stop watching</button>
    </div>
  );
}

/** #13: completion card. */
export function CompletionCard({ stats, recap, resumeFile, celebrate, onDownload, onEditAnswer, onOpenApplications, onNext }: {
  stats: CompletionStats; recap: RecapItem[]; resumeFile?: Pick<StoredResumeFile, "fileName" | "mimeType">; celebrate: boolean;
  onDownload?(): void; onEditAnswer(item: RecapItem): void; onOpenApplications(): void; onNext(): void;
}) {
  return (
    <section className={`jr-done${celebrate ? " is-celebrating" : ""}`} aria-labelledby="jr-done-title">
      {celebrate && <span className="jr-done__burst" aria-hidden="true"><i /><i /><i /><i /><i /><i /></span>}
      <h2 id="jr-done-title"><span aria-hidden="true">✓</span> {stats.headline}</h2>
      <p className="jr-done__today">{appliedTodayText(stats.appliedToday)}</p>
      <ul className="jr-done__stats">
        <li><strong>{stats.filled}</strong> {stats.filled === 1 ? "answer" : "answers"} filled</li>
        <li><strong>{stats.saved}</strong> {stats.saved === 1 ? "answer" : "answers"} saved</li>
        <li>
          Résumé: <strong>{stats.resumeName || "none attached"}</strong>
          {resumeFile && onDownload && <> · <button type="button" className="jr-link" onClick={onDownload}>{resumeDownload(resumeFile).label}</button></>}
        </li>
      </ul>
      {recap.length > 0 && (
        <details className="jr-done__recap">
          <summary>Your answers ({recap.length})</summary>
          <ul>
            {recap.map((item) => (
              <li key={item.fieldId}>
                <div><strong>{item.question}</strong><small>{item.value.slice(0, 80)}{item.value.length > 80 ? "…" : ""}</small></div>
                {item.source !== "ai" && <button type="button" className="jr-link" aria-label={`Edit answer for ${item.question}`} onClick={() => onEditAnswer(item)}>Edit</button>}
              </li>
            ))}
          </ul>
        </details>
      )}
      {stats.stillOpen.length > 0 && (
        <div className="jr-done__open">
          <h3>Still open ({plural(stats.stillOpen.length, "application")})</h3>
          <ul>{stats.stillOpen.map((a: ApplicationRecord) => <li key={a.id}><a href={a.url} target="_blank" rel="noreferrer">{a.title || "Untitled role"}</a><small>{a.company}</small></li>)}</ul>
        </div>
      )}
      <div className="jr-done__actions">
        <button type="button" className="jr-link" onClick={onOpenApplications}>See all applications</button>
        <button type="button" className="jr-primary" onClick={onNext}>Start the next one</button>
      </div>
    </section>
  );
}
