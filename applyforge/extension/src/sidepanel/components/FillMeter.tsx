import type { CSSProperties } from "react";
import type { Row } from "../store";

const WORDS = { ok: "filled", review: "to check", missing: "need you" } as const;

/** One square per field, popping in one after another: filled, to check, still empty. */
export function FillMeter({ rows, filled }: { rows: Row[]; filled: number }) {
  return (
    <div className="card" data-testid="fill-meter">
      <p className="count"><strong>{filled}</strong> of {rows.length} fields filled</p>
      <div className="meter" role="img" aria-label={(["ok", "review", "missing"] as const).map((s) => `${rows.filter((r) => r.status === s).length} ${WORDS[s]}`).join(", ")}>
        {rows.map((r, i) => <span key={r.field.field_id} className={`seg seg-${r.status}`} style={{ animationDelay: `${Math.min(i * 40, 1200)}ms` } as CSSProperties} title={`${r.field.label || r.field.name}: ${WORDS[r.status]}`} />)}
      </div>
      <p className="legend"><span className="seg seg-ok" /> filled <span className="seg seg-review" /> check <span className="seg seg-missing" /> needs you</p>
    </div>
  );
}
