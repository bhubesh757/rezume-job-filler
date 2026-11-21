import { useEffect, useMemo, useRef, useState } from "react";
import type { ResumeProfile } from "@rezume/contracts";
import {
  extensionRuntime, fieldLabel, flattenProfile, isScanResponse, isSensitiveField, mapFields, matchOption, MISSING_PREFIX, PROFILE_FACT_LABELS,
  type AutofillCandidate, type SavedAnswer, type ScannedField,
} from "./chrome-api";
import { DEFAULT_SETTINGS, loadAnswers, loadSettings, saveAnswers, saveSettings, upsertAnswers, type AutofillSettings } from "./answers";
import { apiPost } from "../connection/apiConfig";
import "../../autofill.css";

interface AutofillPanelProps { profile: ResumeProfile }
type PanelStatus = "idle" | "scanning" | "thinking" | "filling" | "undoing";
type Skipped = { fieldId: string; reason: string };
type FillState = "pending" | "active" | "ok" | "failed";

const SOURCE_LABEL: Record<AutofillCandidate["source"], string> = { profile: "Profile", answer: "Saved answer", ai: "AI" };

function send(message: Record<string, unknown>): Promise<Record<string, unknown>> {
  const runtime = extensionRuntime();
  if (!runtime) return Promise.reject(new Error("Open this panel from the installed Chrome extension to work with the active tab."));
  return runtime.sendMessage(message).then((result) => {
    if (!result || typeof result !== "object") throw new Error("The page did not return a usable response. Refresh it, then scan again.");
    const record = result as Record<string, unknown>;
    if (record.ok === false) throw new Error(typeof record.error === "string" ? record.error : "The page could not be reached.");
    return record;
  });
}

/** Ask Chrome (from a click) for optional website access; resolves immediately once granted. */
async function ensureSiteAccess() {
  const permissions = (globalThis as typeof globalThis & { chrome?: { permissions?: { request(p: { origins: string[] }): Promise<boolean> } } }).chrome?.permissions;
  try { await permissions?.request({ origins: ["https://*/*", "http://*/*"] }); } catch { /* activeTab may still allow this tab */ }
}

function needsYouReason(reason: string): { group: "sensitive" | "missing" | "choice" | "manual" | "filled"; text: string } {
  if (/excluded/.test(reason)) return { group: "sensitive", text: "Sensitive or legal question — always yours to answer." };
  if (reason.startsWith(MISSING_PREFIX)) return { group: "missing", text: `Add your ${reason.slice(MISSING_PREFIX.length)} in the Resume tab to fill this next time.` };
  if (/No choice on the page/.test(reason)) return { group: "choice", text: reason.replace("No choice on the page matches your", "None of the choices match your") + "." };
  if (/already contains/.test(reason)) return { group: "filled", text: "Already had a value; left as it was." };
  return { group: "manual", text: "No matching profile detail or saved answer. Answer it, then use “Remember my answers”." };
}

export function AutofillPanel({ profile }: AutofillPanelProps) {
  const [status, setStatus] = useState<PanelStatus>("idle");
  const [fields, setFields] = useState<ScannedField[]>([]);
  const [candidates, setCandidates] = useState<AutofillCandidate[]>([]);
  const [skipped, setSkipped] = useState<Skipped[]>([]);
  const [pageTitle, setPageTitle] = useState("");
  const [notice, setNotice] = useState("Open an application page, then scan it. Nothing on the page changes until you choose Fill.");
  const [answers, setAnswers] = useState<SavedAnswer[]>([]);
  const [settings, setSettings] = useState<AutofillSettings>(DEFAULT_SETTINGS);
  const [detected, setDetected] = useState(0);
  const [progress, setProgress] = useState<Record<string, FillState>>({});
  const [failures, setFailures] = useState<Record<string, string>>({});
  const [filledCount, setFilledCount] = useState(0);
  const [finished, setFinished] = useState(false);
  const [captured, setCaptured] = useState<Array<{ fieldId: string; question: string; value: string; keep: boolean }>>([]);
  const stopRef = useRef(false);

  useEffect(() => {
    void loadAnswers().then(setAnswers);
    void loadSettings().then(setSettings);
    const runtime = (globalThis as typeof globalThis & { chrome?: { runtime?: { onMessage?: { addListener(l: (m: Record<string, unknown>) => void): void; removeListener(l: (m: Record<string, unknown>) => void): void } } } }).chrome?.runtime;
    const listener = (message: Record<string, unknown>) => {
      if (message.type === "RJF_FORM_DETECTED") setDetected(typeof message.count === "number" ? message.count : 0);
    };
    runtime?.onMessage?.addListener(listener);
    return () => runtime?.onMessage?.removeListener(listener);
  }, []);

  const busy = status !== "idle";
  const selected = candidates.filter((c) => c.selected && c.value.trim());
  const profileKeys = useMemo(() => new Set(candidates.filter((c) => c.source === "profile").map((c) => c.fieldId)), [candidates]);

  useEffect(() => {
    if (!fields.length) return;
    void send({ type: "RJF_HIGHLIGHT_ACTIVE_TAB", fields: candidates.map((c) => ({ fieldId: c.fieldId, confidence: c.confidence, selected: c.selected })) }).catch(() => undefined);
  }, [candidates, fields.length]);

  async function aiSuggestions(scanned: ScannedField[], mapped: AutofillCandidate[], left: Skipped[]): Promise<AutofillCandidate[]> {
    const unsure = left.filter((s) => s.reason === "No confident match to a profile fact").map((s) => scanned.find((f) => f.id === s.fieldId)!)
      .filter((f) => f && !isSensitiveField(f) && !f.hasValue && (f.kind !== "textarea"));
    if (!settings.useAi || !unsure.length) return [];
    const payload = { fields: unsure.slice(0, 80).map((f) => ({ id: f.id, question: fieldLabel(f).slice(0, 300), kind: f.kind ?? "text", ...(f.options?.length ? { options: f.options.slice(0, 60).map((o) => o.slice(0, 120)) } : {}) })) };
    const result = await apiPost<{ mappings?: Array<{ id: string; key: string; confidence: number }> }>("/api/autofill/classify", payload);
    const values = flattenProfile(profile);
    const taken = new Set(mapped.map((c) => c.fieldId));
    return (result.mappings ?? []).flatMap((m) => {
      const field = unsure.find((f) => f.id === m.id);
      let value = values[m.key] ?? "";
      if (!field || taken.has(field.id) || !value) return [];
      if (["select", "radio", "combobox"].includes(field.kind ?? "") && field.options?.length) {
        const option = matchOption(field.options, value, m.key);
        if (!option) return [];
        value = option;
      }
      return [{ fieldId: field.id, label: fieldLabel(field), inputType: field.inputType, required: field.required, value, selected: false, confidence: m.confidence, source: "ai" as const, factKey: m.key, reason: `AI suggestion: looks like your ${PROFILE_FACT_LABELS[m.key] ?? m.key}. Check before filling.` }];
    });
  }

  async function scan(reveal = true) {
    if (reveal) await ensureSiteAccess(); // must be the first await after the click
    setStatus("scanning"); setFinished(false); setProgress({}); setFailures({}); setCaptured([]);
    setNotice(reveal ? "Scrolling through the whole page and reading every question…" : "Reading the questions on this page…");
    try {
      const result = await send({ type: "RJF_SCAN_ACTIVE_TAB", reveal });
      if (!isScanResponse(result)) throw new Error("This page does not expose a supported form.");
      setFields(result.fields);
      setPageTitle(typeof result.pageTitle === "string" ? result.pageTitle : "Current page");
      const mapping = mapFields(result.fields, profile, answers);
      let all = mapping.candidates;
      let left = mapping.skipped;
      setCandidates(all); setSkipped(left);
      if (settings.useAi && left.some((s) => s.reason === "No confident match to a profile fact")) {
        setStatus("thinking");
        setNotice("Asking AI about questions the rules could not place (question text only)…");
        try {
          const extra = await aiSuggestions(result.fields, all, left);
          if (extra.length) {
            all = [...all, ...extra];
            const ids = new Set(extra.map((e) => e.fieldId));
            left = left.filter((s) => !ids.has(s.fieldId));
            setCandidates(all); setSkipped(left);
          }
        } catch { /* AI is optional; rules-only results stand */ }
      }
      const ready = all.filter((c) => c.selected).length;
      setNotice(all.length
        ? `${all.length} suggestion${all.length === 1 ? "" : "s"} (${ready} ready to fill). Review them, then Fill.`
        : "No profile details or saved answers match this page yet. Fill it yourself, then use “Remember my answers”.");
    } catch (error) {
      setFields([]); setCandidates([]); setSkipped([]);
      setNotice(error instanceof Error ? error.message : "Could not scan this page.");
    } finally { setStatus("idle"); }
  }

  // Auto-detected application: read the page (without scrolling it) so suggestions are ready.
  useEffect(() => {
    if (detected > 0 && status === "idle" && !fields.length && settings.autoDetect) void scan(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detected]);

  function update(fieldId: string, patch: Partial<AutofillCandidate>) {
    setCandidates((current) => current.map((c) => (c.fieldId === fieldId ? { ...c, ...patch } : c)));
  }

  async function fillSelected() {
    const queue = selected;
    stopRef.current = false;
    setStatus("filling"); setFinished(false); setFailures({});
    setProgress(Object.fromEntries(queue.map((c) => [c.fieldId, "pending" as FillState])));
    let ok = 0;
    for (const candidate of queue) {
      if (stopRef.current) break;
      setProgress((p) => ({ ...p, [candidate.fieldId]: "active" }));
      setNotice(`Filling ${ok + 1} of ${queue.length}: ${candidate.label.slice(0, 60)}`);
      try {
        const result = await send({ type: "RJF_FILL_ACTIVE_TAB", fields: [{ fieldId: candidate.fieldId, value: candidate.value }], final: false });
        const outcome = (Array.isArray(result.results) ? result.results[0] : undefined) as { ok?: boolean; reason?: string } | undefined;
        if (outcome?.ok) { ok += 1; setProgress((p) => ({ ...p, [candidate.fieldId]: "ok" })); }
        else { setProgress((p) => ({ ...p, [candidate.fieldId]: "failed" })); setFailures((f) => ({ ...f, [candidate.fieldId]: outcome?.reason ?? "Could not fill." })); }
      } catch (error) {
        setProgress((p) => ({ ...p, [candidate.fieldId]: "failed" }));
        setFailures((f) => ({ ...f, [candidate.fieldId]: error instanceof Error ? error.message : "Could not fill." }));
      }
    }
    let next = "";
    try { const done = await send({ type: "RJF_FINISH_FILL_ACTIVE_TAB" }); next = typeof done.nextRequiredLabel === "string" ? done.nextRequiredLabel : ""; } catch { /* page changed */ }
    const usedAnswers = new Set(queue.filter((c) => c.source === "answer").map((c) => c.reason));
    if (usedAnswers.size) {
      const updated = answers.map((a) => (usedAnswers.has(`Saved answer to “${a.question}”`) ? { ...a, uses: (a.uses ?? 0) + 1 } : a));
      setAnswers(updated); void saveAnswers(updated);
    }
    setFilledCount(ok); setFinished(true); setStatus("idle");
    setNotice(`${stopRef.current ? "Stopped. " : ""}${ok} of ${queue.length} filled and checked.${next ? ` Next required: “${next}”.` : ""} Review the page and submit it yourself.`);
  }

  async function undo() {
    setStatus("undoing");
    try {
      const result = await send({ type: "RJF_UNDO_ACTIVE_TAB" });
      const reverted = (Array.isArray(result.results) ? result.results as Array<{ ok?: boolean }> : []).filter((r) => r.ok).length;
      setNotice(`${reverted} field${reverted === 1 ? "" : "s"} restored.`);
      setFilledCount(0); setProgress({}); setFinished(false);
    } catch (error) { setNotice(error instanceof Error ? error.message : "Undo was unavailable."); }
    finally { setStatus("idle"); }
  }

  async function goTo(fieldId: string) {
    try { await send({ type: "RJF_FOCUS_ACTIVE_TAB", fieldId }); } catch { setNotice("That field is no longer on the page. Rescan to refresh."); }
  }

  async function captureAnswers() {
    try {
      const result = await send({ type: "RJF_CAPTURE_ACTIVE_TAB" });
      const list = (Array.isArray(result.answers) ? result.answers as Array<{ fieldId: string; question: string; value: string }> : [])
        .filter((a) => !profileKeys.has(a.fieldId) && !Object.values(flattenProfile(profile)).includes(a.value.trim()))
        .map((a) => ({ ...a, keep: true }));
      setCaptured(list);
      setNotice(list.length ? `Found ${list.length} answer${list.length === 1 ? "" : "s"} you typed. Choose which to remember.` : "No new typed answers found on this page (profile details are already stored).");
    } catch (error) { setNotice(error instanceof Error ? error.message : "Could not read your answers from the page."); }
  }

  async function rememberCaptured() {
    const updated = upsertAnswers(answers, captured.filter((c) => c.keep).map((c) => ({ question: c.question, answer: c.value })));
    setAnswers(updated); await saveAnswers(updated); setCaptured([]);
    setNotice(`Saved. ${updated.length} answer${updated.length === 1 ? "" : "s"} remembered in this browser; similar questions will be suggested next time.`);
  }

  async function changeSettings(patch: Partial<AutofillSettings>) {
    const next = { ...settings, ...patch };
    setSettings(next); await saveSettings(next);
  }

  const needsYou = useMemo(() => [
    ...Object.entries(failures).map(([fieldId, reason]) => ({ fieldId, group: "failed" as const, text: `Couldn’t fill: ${reason}` })),
    ...skipped.map((s) => ({ fieldId: s.fieldId, ...needsYouReason(s.reason) })).filter((s) => s.group !== "filled"),
    ...candidates.filter((c) => !c.selected && !progress[c.fieldId]).map((c) => ({ fieldId: c.fieldId, group: "unchecked" as const, text: `Suggestion not selected: “${c.value.slice(0, 40)}”` })),
  ], [failures, skipped, candidates, progress]);

  const label = (fieldId: string) => { const f = fields.find((x) => x.id === fieldId); return f ? fieldLabel(f).split(" · ")[0].replace(/\s*\*$/, "") : "Field"; };
  const doneCount = Object.values(progress).filter((s) => s === "ok" || s === "failed").length;
  const total = Object.keys(progress).length;

  return (
    <section className="autofill-panel" aria-labelledby="autofill-heading">
      <div className="autofill-panel__header">
        <div>
          <p className="autofill-eyebrow">Application assistant</p>
          <h2 id="autofill-heading">Review &amp; fill</h2>
          <p className="autofill-intro">Uses your saved profile and answers. You review everything; the application is never submitted for you.</p>
        </div>
      </div>

      {detected > 0 && !fields.length && (
        <div className="autofill-detected" role="status">
          <strong>Application form spotted</strong> on this page ({detected} questions).
          <button type="button" className="autofill-button autofill-button--small" onClick={() => void scan(true)} disabled={busy}>Scan it</button>
        </div>
      )}

      <div className="autofill-controls">
        <button type="button" className="autofill-button autofill-button--primary" onClick={() => void scan(true)} disabled={busy}>
          {status === "scanning" ? "Scanning…" : status === "thinking" ? "Checking with AI…" : fields.length ? "Rescan page" : "Scan this page"}
        </button>
        {fields.length > 0 && <button type="button" className="autofill-button autofill-button--quiet" onClick={() => void send({ type: "RJF_CLEAR_HIGHLIGHTS_ACTIVE_TAB" }).catch(() => undefined)} disabled={busy}>Clear highlights</button>}
      </div>

      <p className="autofill-notice" role="status" aria-live="polite">{notice}</p>

      {total > 0 && (
        <div className="autofill-progress" aria-label={`Filled ${doneCount} of ${total}`}>
          <div className="autofill-progress__head"><strong>{status === "filling" ? "Filling" : "Filled"}</strong><span>{doneCount} / {total}</span></div>
          <div className="autofill-progress__bar"><i style={{ width: `${total ? (doneCount / total) * 100 : 0}%` }} /></div>
          <ol className="autofill-progress__dots">
            {Object.entries(progress).map(([id, s]) => <li key={id} className={`is-${s}`} title={`${label(id)}: ${s}`}><span className="sr-only">{label(id)}: {s}</span></li>)}
          </ol>
          {status === "filling" && <button type="button" className="autofill-button autofill-button--small" onClick={() => { stopRef.current = true; }}>Stop</button>}
        </div>
      )}

      {fields.length > 0 && !finished && (
        <p className="autofill-page-title">{pageTitle || "Current page"} · {fields.length} questions read · {candidates.length} suggestions · {skipped.length} for you</p>
      )}

      {candidates.length > 0 && !finished && (
        <div className="autofill-list" aria-label="Suggested answers">
          {candidates.map((candidate) => {
            const field = fields.find((f) => f.id === candidate.fieldId);
            const tone = candidate.confidence >= 0.9 ? "High" : candidate.confidence >= 0.65 ? "Check" : "Low";
            return (
              <article className={`autofill-field ${candidate.confidence >= 0.9 ? "autofill-field--high" : "autofill-field--review"}`} key={candidate.fieldId}>
                <div className="autofill-field__top">
                  <label className="autofill-field__select">
                    <input type="checkbox" checked={candidate.selected} onChange={(e) => update(candidate.fieldId, { selected: e.currentTarget.checked })} />
                    <span>{field ? fieldLabel(field).split(" · ")[0] : candidate.label}{candidate.required && <em>Required</em>}</span>
                  </label>
                  <span className={`autofill-source is-${candidate.source}`}>{SOURCE_LABEL[candidate.source]}</span>
                  <span className={`autofill-confidence ${tone === "High" ? "is-high" : "is-review"}`}>{tone}</span>
                </div>
                {field?.options?.length && field.kind !== "text" && field.kind !== "textarea"
                  ? <select className="autofill-value" aria-label={`Answer for ${candidate.label}`} value={candidate.value} onChange={(e) => update(candidate.fieldId, { value: e.currentTarget.value })}>
                      {field.options.map((o) => <option key={o} value={o}>{o}</option>)}
                    </select>
                  : field?.kind === "textarea" || candidate.value.length > 80
                    ? <textarea className="autofill-value" rows={3} aria-label={`Answer for ${candidate.label}`} value={candidate.value} onChange={(e) => update(candidate.fieldId, { value: e.currentTarget.value })} />
                    : <input className="autofill-value" type="text" autoComplete="off" aria-label={`Answer for ${candidate.label}`} value={candidate.value} onChange={(e) => update(candidate.fieldId, { value: e.currentTarget.value })} />}
                <p className="autofill-reason">{candidate.reason}</p>
              </article>
            );
          })}
        </div>
      )}

      {candidates.length > 0 && (
        <div className="autofill-actions">
          {!finished && <button type="button" className="autofill-button autofill-button--primary" onClick={() => void fillSelected()} disabled={busy || !selected.length}>
            {status === "filling" ? "Filling…" : `Fill ${selected.length} selected`}
          </button>}
          {filledCount > 0 && <button type="button" className="autofill-button autofill-button--undo" onClick={() => void undo()} disabled={busy}>{status === "undoing" ? "Restoring…" : `Undo ${filledCount}`}</button>}
          {finished && <button type="button" className="autofill-button autofill-button--quiet" onClick={() => void scan(true)} disabled={busy}>Rescan</button>}
        </div>
      )}

      {fields.length > 0 && needsYou.length > 0 && (
        <details className="autofill-needs" open={finished}>
          <summary>Needs you <span>{needsYou.length}</span></summary>
          <ul>
            {needsYou.map((item) => (
              <li key={`${item.group}-${item.fieldId}`} className={`is-${item.group}`}>
                <div><strong>{label(item.fieldId)}</strong><small>{item.text}</small></div>
                <button type="button" className="autofill-link" onClick={() => void goTo(item.fieldId)}>Go to field</button>
              </li>
            ))}
          </ul>
        </details>
      )}

      {fields.length > 0 && (
        <div className="autofill-learn">
          <button type="button" className="autofill-button autofill-button--quiet" onClick={() => void captureAnswers()} disabled={busy}>Remember my answers from this page</button>
          {captured.length > 0 && (
            <div className="autofill-captured">
              {captured.map((c, i) => (
                <label key={c.fieldId}>
                  <input type="checkbox" checked={c.keep} onChange={(e) => setCaptured((list) => list.map((x, j) => (j === i ? { ...x, keep: e.currentTarget.checked } : x)))} />
                  <span><strong>{c.question}</strong><small>{c.value.slice(0, 140)}{c.value.length > 140 ? "…" : ""}</small></span>
                </label>
              ))}
              <button type="button" className="autofill-button autofill-button--primary autofill-button--small" onClick={() => void rememberCaptured()}>Save selected answers</button>
            </div>
          )}
        </div>
      )}

      <SavedAnswersManager answers={answers} onChange={(next) => { setAnswers(next); void saveAnswers(next); }} />

      <details className="autofill-settings">
        <summary>Autofill settings</summary>
        <label><input type="checkbox" checked={settings.autoDetect} onChange={(e) => void changeSettings({ autoDetect: e.currentTarget.checked })} /> Spot application forms automatically (checked on this device; shows a badge on the icon)</label>
        <label><input type="checkbox" checked={settings.useAi} onChange={(e) => void changeSettings({ useAi: e.currentTarget.checked })} /> Ask AI about questions the rules can’t place (sends question text only — never your answers)</label>
      </details>

      <ul className="autofill-safety">
        <li>Passwords, IDs, payment, demographic, legal and consent questions are never filled or saved.</li>
        <li>Existing values are left alone unless you choose to replace them.</li>
        <li>You submit the application yourself.</li>
      </ul>
    </section>
  );
}

function SavedAnswersManager({ answers, onChange }: { answers: SavedAnswer[]; onChange: (next: SavedAnswer[]) => void }) {
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState("");
  return (
    <details className="autofill-saved">
      <summary>Saved answers <span>{answers.length}</span></summary>
      <p className="autofill-reason">Reused for similar questions on any application. Stored only in this browser.</p>
      <ul>
        {answers.map((a) => (
          <li key={a.id}>
            <label>{a.question}
              <textarea rows={2} value={a.answer} onChange={(e) => onChange(answers.map((x) => (x.id === a.id ? { ...x, answer: e.currentTarget.value, updatedAt: new Date().toISOString() } : x)))} />
            </label>
            <button type="button" className="autofill-link" onClick={() => onChange(answers.filter((x) => x.id !== a.id))} aria-label={`Delete saved answer to ${a.question}`}>Delete</button>
          </li>
        ))}
      </ul>
      <div className="autofill-saved__add">
        <input type="text" placeholder="Question, e.g. What is your notice period?" value={question} onChange={(e) => setQuestion(e.currentTarget.value)} aria-label="New question" />
        <textarea rows={2} placeholder="Your answer" value={answer} onChange={(e) => setAnswer(e.currentTarget.value)} aria-label="Answer to the new question" />
        <button type="button" className="autofill-button autofill-button--small" disabled={!question.trim() || !answer.trim()} onClick={() => { onChange(upsertAnswers(answers, [{ question, answer }])); setQuestion(""); setAnswer(""); }}>Add answer</button>
      </div>
    </details>
  );
}

export default AutofillPanel;
