import type { Row } from "../store";

const WORDS = { ok: "filled", review: "to check", missing: "need you" } as const;

/** One segment per field: what was filled, what to check, what is still empty. */
export function FillMeter({ rows, filled }: { rows: Row[]; filled: number }) {
  return (
    <div className="card" data-testid="fill-meter">
      <p><strong>{filled}</strong> of {rows.length} fields filled</p>
      <div className="meter" role="img" aria-label={(["ok", "review", "missing"] as const).map((s) => `${rows.filter((r) => r.status === s).length} ${WORDS[s]}`).join(", ")}>
        {rows.map((r) => <span key={r.field.field_id} className={`seg seg-${r.status}`} title={`${r.field.label || r.field.name}: ${WORDS[r.status]}`} />)}
      </div>
    </div>
  );
}
