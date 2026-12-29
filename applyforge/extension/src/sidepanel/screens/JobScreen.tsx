import { useAppStore } from "../context";

export function JobScreen() {
  const useStore = useAppStore();
  const detect = useStore((s) => s.detect);
  const detectJob = useStore((s) => s.detectJob);
  const setScreen = useStore((s) => s.setScreen);
  const mapFields = useStore((s) => s.mapFields);
  const job = detect?.detect.job;
  return (
    <section aria-labelledby="job-h">
      <h2 id="job-h">Job</h2>
      <button type="button" onClick={() => void detectJob()}>Read this page</button>
      {detect ? (
        <div className="card" data-testid="job-card">
          <p className="platform">Platform: <strong>{detect.detect.platform}</strong>{detect.detect.isApplicationForm ? " · application form found" : detect.detect.isJobPage ? " · job page" : " · not a job page"}</p>
          <h3>{job?.title || "Untitled job"}</h3>
          <p>{[job?.company, job?.location].filter(Boolean).join(" · ")}</p>
          {detect.match ? (
            <div className="match" data-testid="match">
              <p>Match score: <strong>{Math.round(detect.match.score)}</strong>/100</p>
              {detect.match.matched.length ? <p>Matched: {detect.match.matched.slice(0, 8).join(", ")}</p> : null}
              {detect.match.missing.length ? <p>Missing: {detect.match.missing.slice(0, 8).join(", ")}</p> : null}
            </div>
          ) : <p className="muted">No match score (backend offline or signed out).</p>}
          {detect.detect.isApplicationForm ? <button type="button" onClick={() => { setScreen("fill"); void mapFields(); }}>Map the form</button> : null}
        </div>
      ) : <p className="muted">Open a job posting or application, then read the page.</p>}
    </section>
  );
}
