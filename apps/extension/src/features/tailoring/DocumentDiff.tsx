// Whole-document before/after view: unchanged lines plain, changed lines shown with an inline word diff.
import { useMemo } from "react";
import { lineDiff } from "./wordDiff";
import SuggestionDiff from "./SuggestionDiff";

export default function DocumentDiff({ before, after }: { before: string; after: string }) {
  const rows = useMemo(() => {
    const segments = lineDiff(before, after);
    const out: Array<{ kind: "same" | "changed" | "added" | "removed"; before?: string; after?: string }> = [];
    for (let k = 0; k < segments.length; k++) {
      const seg = segments[k];
      const next = segments[k + 1];
      if (seg.kind === "removed" && next?.kind === "added") { out.push({ kind: "changed", before: seg.text, after: next.text }); k++; }
      else if (seg.kind === "same") out.push({ kind: "same", before: seg.text, after: seg.text });
      else if (seg.kind === "added") out.push({ kind: "added", after: seg.text });
      else out.push({ kind: "removed", before: seg.text });
    }
    return out;
  }, [before, after]);
  const changed = rows.filter((row) => row.kind !== "same").length;
  return <div className="lib-docdiff" aria-label="Whole résumé before and after">
    <p className="lib-fine">{changed ? `${changed} line${changed === 1 ? "" : "s"} differ from the source.` : "No changes from the source yet."}</p>
    {rows.map((row, index) => row.kind === "same"
      ? <p key={index} className="lib-docline">{row.before || " "}</p>
      : row.kind === "changed"
        ? <div key={index} className="lib-docline changed"><SuggestionDiff originalText={row.before!} proposedText={row.after!} /></div>
        : row.kind === "added"
          ? <p key={index} className="lib-docline added"><ins className="rjf-ins"><span className="rjf-sr">added: </span>{row.after}</ins></p>
          : <p key={index} className="lib-docline removed"><del className="rjf-del"><span className="rjf-sr">removed: </span>{row.before}</del></p>)}
  </div>;
}
