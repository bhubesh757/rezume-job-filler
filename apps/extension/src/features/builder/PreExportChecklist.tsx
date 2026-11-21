// Owner: Claude (extension UI half). Pre-export review panel.
// Integration: render before calling exportPdf/exportDocx (Codex-owned exporter). See features/CLAUDE_HANDOFF.md.
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { ResumeProfile } from "@rezume/contracts";
import { runPreExportCheck, type ExportSectionKey, type PreExportIssue, type PreExportOptions } from "./preExportCheck";
import "../review-ui.css";

export interface PreExportChecklistProps {
  profile: ResumeProfile;
  format: "pdf" | "docx";
  sectionOrder?: ExportSectionKey[];
  fontSizes?: PreExportOptions["fontSizes"];
  /** Called when the user chooses to export. */
  onExport: () => void;
  onCancel: () => void;
  /** Optional: focus the editor field for an entity. */
  onEdit?: (targetId: string) => void;
}

const SEVERITY_LABEL: Record<PreExportIssue["severity"], string> = { blocker: "Fix first", warning: "Check", info: "Tip" };

export default function PreExportChecklist({ profile, format, sectionOrder, fontSizes, onExport, onCancel, onEdit }: PreExportChecklistProps) {
  const headingId = useId();
  const result = useMemo(() => runPreExportCheck(profile, { sectionOrder, fontSizes }), [profile, sectionOrder, fontSizes]);
  const [acknowledged, setAcknowledged] = useState(false);
  const blockers = result.issues.filter((issue) => issue.severity === "blocker").length;
  const canExport = result.ready || acknowledged;
  const headingRef = useRef<HTMLHeadingElement>(null);
  // Move focus to the panel when it opens so keyboard and screen-reader users land on it.
  useEffect(() => {
    headingRef.current?.focus();
    headingRef.current?.scrollIntoView({ block: "nearest" });
  }, []);

  return <section className="rjf-review rjf-precheck" role="region" aria-labelledby={headingId}>
    <header className="rjf-review-head">
      <h2 id={headingId} ref={headingRef} tabIndex={-1}>Before you export {format.toUpperCase()}</h2>
      <p>About {result.estimatedPages} page{result.estimatedPages === 1 ? "" : "s"}. {result.issues.length ? `${result.issues.length} item${result.issues.length === 1 ? "" : "s"} to look at.` : "No problems found."}</p>
    </header>

    {result.issues.length > 0 && <ul className="rjf-issue-list">
      {result.issues.map((issue) => <li key={issue.id} className={`rjf-issue rjf-${issue.severity}`}>
        <span className="rjf-badge">{SEVERITY_LABEL[issue.severity]}</span>
        <span className="rjf-issue-text">{issue.message}</span>
        {issue.targetId && onEdit && <button type="button" className="rjf-link" onClick={() => onEdit(issue.targetId!)}>Edit</button>}
      </li>)}
    </ul>}

    {blockers > 0 && <label className="rjf-ack">
      <input type="checkbox" checked={acknowledged} onChange={(event) => setAcknowledged(event.currentTarget.checked)} />
      <span>I understand {blockers === 1 ? "this issue" : `these ${blockers} issues`} and want to export anyway.</span>
    </label>}

    <div className="rjf-actions">
      <button type="button" className="rjf-btn rjf-btn-quiet" onClick={onCancel}>Keep editing</button>
      <button type="button" className="rjf-btn rjf-btn-primary" disabled={!canExport} onClick={onExport}>Export {format.toUpperCase()}</button>
    </div>
    <p className="rjf-fineprint">Exporting happens in this browser. Nothing is uploaded.</p>
  </section>;
}
