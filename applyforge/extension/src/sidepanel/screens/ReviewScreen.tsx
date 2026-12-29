import { useMemo } from "react";
import { useAppStore } from "../context";
import { approveGate, rowsOf } from "../store";
import { display } from "../components/FieldRow";

export function ReviewScreen() {
  const useStore = useAppStore();
  const s = useStore();
  const rows = useMemo(() => rowsOf(s.fields, s.mappings), [s.fields, s.mappings]);
  const gate = approveGate(rows, s.review, s.duplicateConfirmed, Boolean(s.settings?.killSwitch));
  const job = s.detect?.detect.job;
  return (
    <section aria-labelledby="review-h">
      <h2 id="review-h">Review &amp; approve</h2>
      <p>{job?.title || "This application"}{job?.company ? ` at ${job.company}` : ""}</p>
      <button type="button" className="ghost" onClick={() => void s.loadReview()}>Re-check the page</button>
      <ul className="review-list">
        {rows.map((r) => <li key={r.field.field_id} data-status={r.status}><strong>{r.field.label || r.field.name}</strong>: {r.field.html_type === "file" ? "file" : display(r.mapping.value) || <em>empty</em>}</li>)}
      </ul>
      {s.review?.captcha ? <p className="alert" role="alert">A CAPTCHA is on the page. Complete it yourself; ApplyForge never solves it.</p> : null}
      {s.review?.duplicate && !s.duplicateConfirmed ? (
        <div className="alert" role="alert">
          <p>You already applied to this job from this browser.</p>
          <button type="button" className="warn" onClick={() => s.confirmDuplicate()}>I know — allow applying again</button>
        </div>
      ) : null}
      {gate.reasons.length ? <ul className="gate" aria-label="Why approval is blocked">{gate.reasons.map((r) => <li key={r}>{r}</li>)}</ul> : null}
      <button type="button" className="approve" disabled={!gate.allowed || Boolean(s.busy)} onClick={() => void s.approveAndSubmit()}>
        Approve &amp; submit this application
      </button>
      {s.submitResult ? (
        <p className={s.submitResult.verified ? "ok" : "alert"} data-testid="submit-result">
          {s.submitResult.submitted ? (s.submitResult.verified ? "Submitted and confirmed." : "Submitted, not confirmed: check the page.") : `Not submitted: ${s.submitResult.reason}`}
        </p>
      ) : null}
    </section>
  );
}
