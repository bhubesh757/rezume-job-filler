import type { AtsReport } from "@rezume/contracts";

/** Compact ATS findings for a single résumé version. */
export default function AtsFindings({ report, checkedAt }: { report: AtsReport; checkedAt?: string }) {
  return <div className="lib-ats" aria-label="ATS check findings">
    <div className="lib-ats-head">
      <strong>{report.overallScore == null ? "Score withheld" : `${report.overallScore}/100`}</strong>
      <span>Estimated readiness · confidence {report.confidence}{checkedAt ? ` · checked ${new Date(checkedAt).toLocaleString()}` : ""}</span>
    </div>
    <ul className="lib-ats-components">
      {report.components.map((component) => <li key={component.id}>
        <span>{component.label}</span><b>{component.score}/{component.maxScore}</b>
        {component.fixes.length > 0 && <small>{component.fixes.join(" ")}</small>}
      </li>)}
    </ul>
    {report.matchedRequirements.length > 0 && <p className="lib-ats-line"><b>Matched:</b> {report.matchedRequirements.map((item) => item.phrase).join(" · ")}</p>}
    {report.missingRequirements.length > 0 && <p className="lib-ats-line"><b>Not found:</b> {report.missingRequirements.join(" · ")}</p>}
    {report.caveats.length > 0 && <p className="lib-fine">{report.caveats.join(" ")}</p>}
    <p className="lib-fine">An explainable estimate, not an employer’s ATS result. Add missing items only if they are true for you.</p>
  </div>;
}
