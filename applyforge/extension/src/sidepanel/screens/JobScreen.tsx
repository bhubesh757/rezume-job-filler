import { useAppStore } from "../context";
import { TailorReview } from "../components/TailorReview";

export function JobScreen() {
  const useStore = useAppStore();
  const detect = useStore((s) => s.detect);
  const detectJob = useStore((s) => s.detectJob);
  const setScreen = useStore((s) => s.setScreen);
  const mapFields = useStore((s) => s.mapFields);
  const tailored = useStore((s) => s.tailored);
  const letter = useStore((s) => s.coverLetter);
  const tailorResume = useStore((s) => s.tailorResume);
  const draftCoverLetter = useStore((s) => s.draftCoverLetter);
  const autoApply = useStore((s) => s.autoApply);
  const autoApplying = useStore((s) => s.autoApplying);
  const stopAutoApply = useStore((s) => s.stopAutoApply);
  const job = detect?.detect.job;
  return (
    <section aria-labelledby="job-h">
      <h2 id="job-h">Job</h2>
      <button type="button" className={detect ? "ghost" : "primary"} onClick={() => void detectJob()}>Read this page</button>
      {detect ? (
        <div className="card" data-testid="job-card">
          <p className="platform">Platform: <strong>{detect.detect.platform}</strong>{detect.detect.isApplicationForm ? " · application form found" : detect.detect.isJobPage ? " · job page" : " · not a job page"}</p>
          <h3>{job?.title || "Untitled job"}</h3>
          <p>{[job?.company, job?.location].filter(Boolean).join(" · ")}</p>
          {detect.match ? (
            <div className="match" data-testid="match">
              <p>Match score: <strong>{Math.round(detect.match.score)}</strong>/100</p>
              {detect.match.matched.length + detect.match.missing.length ? <p>You have {detect.match.matched.length} of {detect.match.matched.length + detect.match.missing.length} skills the job names</p> : null}
              <ul className="chips" aria-label="Skills">
                {detect.match.matched.slice(0, 8).map((k) => <li key={k} className="chip chip-have" title="In your profile">✓ {k}</li>)}
                {detect.match.missing.slice(0, 8).map((k) => <li key={k} className="chip chip-miss" title="Not in your profile">+ {k}</li>)}
              </ul>
            </div>
          ) : <p className="muted">No match score (backend offline or signed out).</p>}
          <div className="actions">
            {autoApplying ? <button type="button" className="warn" onClick={() => stopAutoApply()}>Stop auto apply</button> : null}
            {detect.detect.isApplicationForm ? <button type="button" className="primary" onClick={() => void autoApply()}>Auto apply (stops before submit)</button> : null}
            {detect.detect.isApplicationForm ? <button type="button" onClick={() => { setScreen("fill"); void mapFields(); }}>Map the form</button> : null}
            {detect.jobId ? <button type="button" onClick={() => void tailorResume()}>Tailor my resume</button> : null}
            {detect.jobId ? <button type="button" onClick={() => void draftCoverLetter()}>Draft a cover letter</button> : null}
          </div>
        </div>
      ) : <p className="muted">Open a job posting or application, then read the page.</p>}
      {tailored ? <TailorReview key={tailored.resume_text} result={tailored} /> : null}
      {letter ? (
        <div className="card">
          <label htmlFor="af-letter">Cover letter draft (edit before you use it)</label>
          <textarea id="af-letter" key={letter.text} rows={12} defaultValue={letter.text} />
        </div>
      ) : null}
    </section>
  );
}
