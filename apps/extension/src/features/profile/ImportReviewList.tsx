// Owner: Claude (extension UI half). Review queue for imported facts.
// Integration: render in the Resume tab after an import (App.tsx, Codex-owned). See features/CLAUDE_HANDOFF.md.
import { useId, useMemo, useState } from "react";
import type { ResumeProfile } from "@rezume/contracts";
import { buildReviewQueue, confirmFacts, discardFacts, type ReviewItem } from "./reviewQueue";
import "../review-ui.css";

export interface ImportReviewListProps {
  profile: ResumeProfile;
  onChange: (next: ResumeProfile) => void;
  /** Optional: focus the editor for a role/education entry that needs an edit. */
  onEdit?: (id: string) => void;
}

const KIND_LABEL: Record<ReviewItem["kind"], string> = {
  skill: "Skill", certification: "Certification", project: "Project", summary: "Summary", bullet: "Bullet", role: "Role", education: "Education",
};

export default function ImportReviewList({ profile, onChange, onEdit }: ImportReviewListProps) {
  const headingId = useId();
  const queue = useMemo(() => buildReviewQueue(profile), [profile]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  if (!queue.length) return null;

  const confirmable = queue.filter((item) => item.confirmable);
  const toggle = (id: string) => setSelected((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const apply = (action: "confirm" | "discard", ids: Set<string>) => {
    onChange(action === "confirm" ? confirmFacts(profile, ids) : discardFacts(profile, ids));
    setSelected(new Set());
  };

  return <section className="rjf-review" role="region" aria-labelledby={headingId}>
    <header className="rjf-review-head">
      <h2 id={headingId}>Review imported details <span className="rjf-count">{queue.length}</span></h2>
      <p>These were read from your file automatically and may be wrong. Confirm what is accurate, fix or remove the rest. Unconfirmed items stay marked as drafts.</p>
    </header>
    <ul className="rjf-issue-list">
      {queue.map((item) => <li key={item.id} className={`rjf-issue rjf-${item.confidence === "low" ? "blocker" : "warning"}`}>
        {item.confirmable
          ? <input type="checkbox" aria-label={`Select ${KIND_LABEL[item.kind].toLowerCase()}: ${item.label.slice(0, 80)}`} checked={selected.has(item.id)} onChange={() => toggle(item.id)} />
          : <span className="rjf-badge">Needs edit</span>}
        <span className="rjf-issue-text"><strong>{KIND_LABEL[item.kind]}:</strong> {item.label.length > 160 ? `${item.label.slice(0, 160)}…` : item.label}<small>{item.reason}</small></span>
        {!item.confirmable && onEdit && <button type="button" className="rjf-link" onClick={() => onEdit(item.id.split(":")[0])}>Edit</button>}
      </li>)}
    </ul>
    {confirmable.length > 0 && <div className="rjf-actions">
      <button type="button" className="rjf-btn rjf-btn-quiet" disabled={!selected.size} onClick={() => apply("discard", selected)}>Remove selected</button>
      <button type="button" className="rjf-btn rjf-btn-quiet" disabled={!selected.size} onClick={() => apply("confirm", selected)}>Confirm selected</button>
      <button type="button" className="rjf-btn rjf-btn-primary" onClick={() => apply("confirm", new Set(confirmable.map((item) => item.id)))}>All {confirmable.length} are accurate</button>
    </div>}
  </section>;
}
