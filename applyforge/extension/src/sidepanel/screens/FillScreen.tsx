import { useMemo } from "react";
import { useAppStore } from "../context";
import { rowsOf } from "../store";
import { FieldRow } from "../components/FieldRow";
import { FillMeter } from "../components/FillMeter";

export function FillScreen() {
  const useStore = useAppStore();
  const fields = useStore((s) => s.fields);
  const mappings = useStore((s) => s.mappings);
  const mode = useStore((s) => s.mode);
  const fillResult = useStore((s) => s.fillResult);
  const autoApplying = useStore((s) => s.autoApplying);
  const { mapFields, draftAnswers, editValue, fill, nextStep, setScreen, loadReview } = useStore.getState();
  const rows = useMemo(() => rowsOf(fields, mappings), [fields, mappings]);
  const counts = { missing: rows.filter((r) => r.status === "missing").length, review: rows.filter((r) => r.status === "review").length };
  return (
    <section aria-labelledby="fill-h">
      <h2 id="fill-h">Fill</h2>
      <div className="toolbar">
        {autoApplying ? <button type="button" className="warn" onClick={() => useStore.getState().stopAutoApply()}>Stop auto apply</button> : null}
        {fillResult?.filled.length ? <button type="button" className="ghost" onClick={() => void useStore.getState().undoFill()}>Undo fill</button> : null}
        <button type="button" onClick={() => void mapFields()}>Map fields</button>
        {mode === "backend" ? <button type="button" className="ghost" disabled={!rows.length} onClick={() => void draftAnswers()}>Draft answers</button> : null}
        <button type="button" className="primary" disabled={!rows.length} onClick={() => void fill()}>Fill the page</button>
        <button type="button" className="ghost" onClick={() => void nextStep()}>Next step</button>
      </div>
      {mode === "offline" ? <p className="notice-offline">Backend offline: rules-only mapping from your saved profile.</p> : null}
      {rows.length ? <p className="summary" data-testid="fill-summary">{rows.length} fields · <span className="t-missing">{counts.missing} required empty</span> · <span className="t-review">{counts.review} to check</span></p> : <p className="muted">Map the form to see its fields.</p>}
      {fillResult && rows.length ? <FillMeter rows={rows} filled={fillResult.filled.length} /> : null}
      <ul className="rows">{rows.map((r) => <FieldRow key={r.field.field_id} row={r} onEdit={(v) => editValue(r.field.field_id, v)} />)}</ul>
      {fillResult?.skipped.length ? (
        <details><summary>{fillResult.skipped.length} field(s) not filled</summary><ul>{fillResult.skipped.map((s) => <li key={s.field_id}>{s.field_id}: {s.reason}</li>)}</ul></details>
      ) : null}
      {rows.length ? <button type="button" className="primary" onClick={() => { setScreen("review"); void loadReview(); }}>Review &amp; approve</button> : null}
    </section>
  );
}
