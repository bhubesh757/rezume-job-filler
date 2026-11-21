// Owner: Claude (extension UI half). Inline word diff for a tailoring suggestion.
// Integration: drop into the existing suggestion card's diff-grid in App.tsx (Codex-owned). See features/CLAUDE_HANDOFF.md.
import { useMemo } from "react";
import { changeRatio, wordDiff } from "./wordDiff";
import "../review-ui.css";

export interface SuggestionDiffProps {
  originalText: string;
  proposedText: string;
}

export default function SuggestionDiff({ originalText, proposedText }: SuggestionDiffProps) {
  const segments = useMemo(() => wordDiff(originalText, proposedText), [originalText, proposedText]);
  const ratio = changeRatio(segments);
  if (!originalText.trim()) return <p className="rjf-diff"><ins className="rjf-ins">{proposedText}</ins></p>;

  return <div className="rjf-diff-wrap">
    <p className="rjf-diff">
      {segments.map((segment, index) => segment.kind === "same"
        ? <span key={index}>{segment.text}</span>
        : segment.kind === "added"
          ? <ins key={index} className="rjf-ins"><span className="rjf-sr">added: </span>{segment.text}</ins>
          : <del key={index} className="rjf-del"><span className="rjf-sr">removed: </span>{segment.text}</del>)}
    </p>
    <p className="rjf-fineprint">{Math.round(ratio * 100)}% of the proposed words are new. Underlined words were added; struck words were removed.</p>
  </div>;
}
