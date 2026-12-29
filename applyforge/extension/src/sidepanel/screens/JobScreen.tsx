import { useEffect } from "react";
import { useAppStore } from "../context";
import { TailorReview } from "../components/TailorReview";
import { MatchRing } from "../components/MatchRing";
import { Writing } from "../components/Writing";

export const TAILORING = "Tailoring your resume";

export function JobScreen() {
  const useStore = useAppStore();
  const detect = useStore((s) => s.detect);
  const busy = useStore((s) => s.busy);
  const tailored = useStore((s) => s.tailored);
  const letter = useStore((s) => s.coverLetter);
  const resumeName = useStore((s) => s.resumeName);
  const jobResume = useStore((s) => s.jobResume);
  const jobCover = useStore((s) => s.jobCover);
  const autoApplying = useStore((s) => s.autoApplying);
  const { detectJob, setScreen, mapFields, tailorResume, cancelTailor, draftCoverLetter, autoApply, stopAutoApply, loadResumeName, applyWithResume, attachCover } = useStore.getState();
  useEffect(() => { void loadResumeName(); }, [loadResumeName]);
  const job = detect?.detect.job;
  const match = detect?.match;
  const total = match ? match.matched.length + match.missing.length : 0;
  const inUse = jobResume ? "Tailored for this job" : resumeName;
  return (
    <section aria-labelledby="job-h">
      <h2 id="job-h" className="sr-only">Job</h2>
      <button type="button" className={detect ? "ghost read" : "primary big"} onClick={() => void detectJob()}>Read this page</button>
      {detect ? (
        <>
          <div className="card hero" data-testid="job-card">
            <div className="hero-head">
              <span className="avatar" aria-hidden="true">{(job?.company || job?.title || "?").charAt(0).toUpperCase()}</span>
              <div className="hero-title">
                <h3>{job?.title || "Untitled job"}</h3>
                <p>{[job?.company, job?.location].filter(Boolean).join(" · ")}</p>
              </div>
              {match ? <div data-testid="match"><MatchRing score={match.score} /></div> : null}
            </div>
            <p className={detect.detect.isApplicationForm ? "onpage live" : "onpage"}>{detect.detect.isApplicationForm ? "Application form on this page" : detect.detect.isJobPage ? "Job posting on this page" : "This does not look like a job page"} · <strong>{detect.detect.platform}</strong></p>
            {match ? (
              <>
                {total ? <p className="muted">You have {match.matched.length} of {total} skills the job names</p> : null}
                <ul className="chips" aria-label="Skills">
                  {match.matched.slice(0, 8).map((k) => <li key={k} className="chip chip-have" title="In your profile">✓ {k}</li>)}
                  {match.missing.slice(0, 8).map((k) => <li key={k} className="chip chip-miss" title="Not in your profile">+ {k}</li>)}
                </ul>
              </>
            ) : <p className="muted">No match score (backend offline or signed out).</p>}
            {job?.description ? <details><summary>See the description</summary><p className="description">{job.description.slice(0, 4000)}</p></details> : null}
          </div>
          <div className="card resume-row">
            <span className="doc" aria-hidden="true" />
            <div><small>Goes in with</small><strong>{inUse || "No resume saved yet"}</strong></div>
            <button type="button" onClick={() => setScreen("settings")}>Change</button>
          </div>
          {busy === TAILORING ? <Writing skills={match?.matched ?? []} onCancel={cancelTailor} /> : (
            <div className="actions">
              {autoApplying ? <button type="button" className="warn big" onClick={stopAutoApply}>Stop auto apply</button> : null}
              {detect.jobId ? <button type="button" className="primary big shine" onClick={() => void tailorResume()}>✦ Tailor &amp; apply</button> : null}
              {detect.detect.isApplicationForm ? <button type="button" className="big" onClick={() => void autoApply()}>Fill application</button> : null}
              <div className="toolbar">
                {detect.detect.isApplicationForm ? <button type="button" className="ghost" onClick={() => { setScreen("fill"); void mapFields(); }}>Map the form</button> : null}
                {detect.jobId ? <button type="button" className="ghost" onClick={() => void draftCoverLetter()}>Cover letter</button> : null}
              </div>
              <p className="muted center">Nothing is submitted until you press Approve.</p>
            </div>
          )}
        </>
      ) : <p className="muted">Open a job posting or application, then read the page.</p>}
      {tailored ? <TailorReview key={tailored.resume_text} result={tailored} onUse={(text) => void applyWithResume(text)} /> : null}
      {letter ? (
        <div className="card">
          <label htmlFor="af-letter">Cover letter draft (edit before you use it)</label>
          <textarea id="af-letter" key={letter.text} rows={12} defaultValue={letter.text} />
          <div className="toolbar">
            <button type="button" onClick={() => void navigator.clipboard?.writeText(letterText())}>Copy</button>
            <button type="button" onClick={() => attachCover(letterText())}>{jobCover ? "Attached ✓" : "Attach as PDF"}</button>
          </div>
        </div>
      ) : null}
    </section>
  );
}

const letterText = () => (document.getElementById("af-letter") as HTMLTextAreaElement).value;
