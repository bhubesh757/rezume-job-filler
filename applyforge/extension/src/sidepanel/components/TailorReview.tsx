import { useState } from "react";
import type { TailorResult } from "../../core/ApiClient";

/** Each suggested change can be switched off; the text below is rebuilt from the ones you keep. */
export function TailorReview({ result, onUse }: { result: TailorResult; onUse?: (text: string) => void }) {
  const edits = result.edits ?? [];
  const [off, setOff] = useState<ReadonlySet<number>>(new Set());
  const text = edits.reduce((t, e, i) => (off.has(i) ? t.replace(e.after, () => e.before) : t), result.resume_text);
  const toggle = (i: number) => setOff((old) => { const next = new Set(old); if (!next.delete(i)) next.add(i); return next; });
  return (
    <div className="card" data-testid="tailor-review">
      <h3>Tailored resume</h3>
      {edits.length ? <p className="muted">{edits.length - off.size} of {edits.length} changes kept</p> : <p className="muted">Nothing to change for this job.</p>}
      {edits.map((e, i) => (
        <div className={off.has(i) ? "edit edit-off" : "edit"} key={e.section}>
          <label className="check"><input type="checkbox" checked={!off.has(i)} onChange={() => toggle(i)} />{e.section}</label>
          <p className="after">{highlight(e.before, e.after)}</p>
          <p className="hint">{e.reason}</p>
          <details><summary>What it says now</summary><p>{e.before || "(empty)"}</p></details>
        </div>
      ))}
      <label htmlFor="af-tailored">Full text (edit before you use it)</label>
      <textarea id="af-tailored" key={text} rows={12} defaultValue={text} />
      <div className="actions">
        {onUse ? <button type="button" className="primary" onClick={() => onUse(current())}>Apply with {edits.length - off.size} change{edits.length - off.size === 1 ? "" : "s"}</button> : null}
        <button type="button" onClick={() => download(current())}>Download as text</button>
      </div>
      {result.missing.length ? <p className="muted">The job also asks for {result.missing.join(", ")}. Not added: your profile does not list it.</p> : null}
    </div>
  );
}

/** Words that are new compared with what it says now are marked. */
function highlight(before: string, after: string) {
  const had = new Set(before.toLowerCase().split(/[^\p{L}\p{N}+#]+/u));
  return after.split(/(\s+)/).map((w, i) => {
    const bare = w.toLowerCase().replace(/[^\p{L}\p{N}+#]/gu, "");
    return bare && !had.has(bare) ? <mark key={i}>{w}</mark> : w;
  });
}

const current = () => (document.getElementById("af-tailored") as HTMLTextAreaElement).value;

function download(text: string): void {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
  a.download = "resume-tailored.txt";
  a.click();
  URL.revokeObjectURL(a.href);
}
