// Autopilot in the side panel: live status of the run on the active tab, Stop / Resume, recent runs, settings.
// The run itself lives in the background service worker; this view only reads it and sends commands.
import { useEffect, useState } from "react";
import { extensionRuntime, type SavedAnswer } from "../autofill/chrome-api";
import { upsertAnswers } from "../autofill/answers";
import { DEFAULT_AUTOPILOT_SETTINGS, PAUSE_TEXT, type AutopilotMode, type AutopilotRun, type AutopilotSettings, type RunState, type StandingConsents } from "./contracts";
import { findStandingAnswer, STANDING_QUESTIONS } from "./classify";
import { loadAutopilotSettings, loadRunHistory, saveAutopilotSettings } from "./store";
import "./bot.css";

const STATE_TEXT: Record<RunState, string> = {
  detecting: "Looking at the page", opening: "Opening the application", reading: "Reading the questions", mapping: "Matching your answers",
  filling: "Filling", verifying: "Checking what was filled", advancing: "Moving to the next page", ready_to_submit: "Ready to submit",
  submitting: "Submitting", confirming: "Waiting for the site's confirmation", paused: "Paused — your turn", done: "Application sent",
  failed: "Stopped", stopped: "Stopped",
};
const MODE_TEXT: Record<AutopilotMode, string> = { off: "Off", assist: "Assist", autopilot: "Autopilot" };

const CONSENTS: Array<{ key: keyof StandingConsents; title: string; text: string }> = [
  { key: "truthfulness", title: "“The information I gave is true and complete”", text: "Tick declarations that you certify your answers are accurate. Only turn on if your profile and saved answers are correct." },
  { key: "dataProcessing", title: "Privacy notice / data processing", text: "Tick boxes agreeing that the employer may store and process your application under its privacy notice." },
  { key: "demographicProcessing", title: "Use of voluntary demographic answers", text: "Tick boxes consenting to the employer processing your voluntary EEO answers." },
  { key: "marketing", title: "Job alerts and talent communities", text: "Opt in to marketing, newsletters and talent pools. Never needed to apply; off is recommended." },
];

type Runtime = { sendMessage(m: Record<string, unknown>): Promise<unknown>; onMessage?: { addListener(l: (m: Record<string, unknown>) => void): void; removeListener(l: (m: Record<string, unknown>) => void): void } };
const runtime = () => (globalThis as typeof globalThis & { chrome?: { runtime?: Runtime } }).chrome?.runtime;
const tabsApi = () => (globalThis as typeof globalThis & { chrome?: { tabs?: { onActivated?: { addListener(l: () => void): void; removeListener(l: () => void): void } } } }).chrome?.tabs;

async function ask(type: string, extra: Record<string, unknown> = {}): Promise<{ ok?: boolean; run?: AutopilotRun; tabId?: number; error?: string }> {
  const rt = extensionRuntime();
  if (!rt) return { ok: false, error: "Open this panel from the installed Chrome extension." };
  try { return ((await rt.sendMessage({ type, ...extra })) ?? {}) as { ok?: boolean; run?: AutopilotRun; tabId?: number; error?: string }; }
  catch (error) { return { ok: false, error: error instanceof Error ? error.message : "The extension did not answer." }; }
}

const linesOf = (text: string) => text.split(/[\n,]+/).map((l) => l.trim()).filter(Boolean);
const ago = (iso?: string) => {
  if (!iso) return "";
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  return s < 60 ? "just now" : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : new Date(iso).toLocaleDateString();
};

interface Props {
  answers: SavedAnswer[];
  onAnswersChange(next: SavedAnswer[]): void;
  /** Tells the Autofill panel which mode is on (so its own automatic scan / Apply press stays out of the way). */
  onMode?(mode: AutopilotMode): void;
}

export function AutopilotPanel({ answers, onAnswersChange, onMode }: Props) {
  const [settings, setSettings] = useState<AutopilotSettings>(DEFAULT_AUTOPILOT_SETTINGS);
  const [run, setRun] = useState<AutopilotRun | undefined>();
  const [tabId, setTabId] = useState<number | undefined>();
  const [history, setHistory] = useState<AutopilotRun[]>([]);
  const [message, setMessage] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [understood, setUnderstood] = useState(false);

  const refresh = async () => {
    const r = await ask("RJF_AUTOPILOT_STATUS");
    if (typeof r.tabId === "number") setTabId(r.tabId);
    setRun(r.run);
    setHistory(await loadRunHistory());
  };

  useEffect(() => {
    void loadAutopilotSettings().then((s) => { setSettings(s); onMode?.(s.mode); });
    void refresh();
    const listener = (m: Record<string, unknown>) => {
      if (m.type === "RJF_AUTOPILOT_UPDATE") {
        const next = m.run as AutopilotRun | undefined;
        if (!next) return;
        if (m.active === true || next.tabId === tabId) { setRun(next); setTabId(next.tabId); }
        if (["paused", "done", "failed", "stopped"].includes(next.state)) void loadRunHistory().then(setHistory);
      }
      if (m.type === "RJF_FORM_DETECTED" && m.active === true) void refresh();
    };
    const onTab = () => void refresh();
    runtime()?.onMessage?.addListener(listener);
    tabsApi()?.onActivated?.addListener(onTab);
    return () => { runtime()?.onMessage?.removeListener(listener); tabsApi()?.onActivated?.removeListener(onTab); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabId]);

  async function change(patch: Partial<AutopilotSettings>) {
    const next = { ...settings, ...patch };
    setSettings(next);
    await saveAutopilotSettings(next);
    if (patch.mode) onMode?.(patch.mode);
  }

  function chooseMode(mode: AutopilotMode) {
    if (mode === "autopilot" && settings.mode !== "autopilot") { setConfirming(true); setUnderstood(false); return; }
    setConfirming(false);
    void change({ mode });
  }

  async function command(type: string) {
    setMessage("");
    const r = await ask(type, tabId !== undefined && type !== "RJF_AUTOPILOT_START" ? { tabId } : {});
    if (r.ok === false && r.error) setMessage(r.error);
    if (r.run) setRun(r.run);
    if (typeof r.tabId === "number") setTabId(r.tabId);
    setHistory(await loadRunHistory());
  }

  const live = run && !["done", "failed", "stopped"].includes(run.state);
  const finished = run && !live;
  const pause = run?.pause;

  return (
    <section className="autopilot" aria-labelledby="autopilot-heading">
      <div className="autopilot__head">
        <h3 id="autopilot-heading">Autopilot</h3>
        <span className={`autopilot__mode is-${settings.mode}`}>{MODE_TEXT[settings.mode]}</span>
        {!live && settings.mode !== "off" && <button type="button" className="autofill-button autofill-button--small autofill-button--primary" onClick={() => void command("RJF_AUTOPILOT_START")}>Run on this tab</button>}
      </div>
      <p className="autofill-reason">
        {settings.mode === "off" ? "Off: nothing happens automatically. Use Scan and Fill below."
          : settings.mode === "assist" ? "Assist: opens, reads and fills applications by itself, even with this panel closed. You press Submit."
          : "Autopilot: fills and submits applications in your name when every check passes; it pauses for anything it shouldn't answer."}
      </p>

      {run && (
        <div className="autopilot__run" role="status" aria-live="polite">
          <div className="autopilot__state">
            <strong>{STATE_TEXT[run.state]}</strong>
            <small>{run.title || run.postingKey}{run.company ? ` · ${run.company}` : ""}</small>
          </div>
          <small>Page {Math.max(1, run.step)} · {run.filled} field{run.filled === 1 ? "" : "s"} filled{run.leftForYou ? ` · ${run.leftForYou} left for you` : ""}</small>
          {pause && run.state === "paused" && (
            <div className="autopilot__pause">
              <strong>{PAUSE_TEXT[pause.reason]}</strong>
              {pause.detail && <div><small>{pause.detail}</small></div>}
              {pause.questions?.length ? <ul>{pause.questions.map((q) => <li key={q}>{q}</li>)}</ul> : null}
            </div>
          )}
          {finished && <div className={`autopilot__pause ${run.state === "done" ? "is-done" : ""}`}><small>{run.events.at(-1)?.note}</small></div>}
          <div className="autopilot__actions">
            {live && <button type="button" className="autofill-button autofill-button--small" onClick={() => void command("RJF_AUTOPILOT_STOP")}>Stop</button>}
            {run.state === "paused" && pause?.reason !== "duplicate" && <button type="button" className="autofill-button autofill-button--small autofill-button--primary" onClick={() => void command("RJF_AUTOPILOT_RESUME")}>Resume</button>}
          </div>
        </div>
      )}
      {message && <p className="autofill-reason" role="alert">{message}</p>}

      {history.length > 0 && (
        <details className="autofill-saved">
          <summary>Recent runs <span>{history.length}</span></summary>
          <ul className="autopilot__recent">
            {history.slice(0, 10).map((r) => (
              <li key={r.id}>
                <span>{r.title || r.postingKey}{r.company ? ` · ${r.company}` : ""}<br /><small>{r.state === "paused" && r.pause ? `Paused: ${r.pause.reason.replace(/_/g, " ")}` : STATE_TEXT[r.state]}</small></span>
                <small>{ago(r.confirmedAt ?? r.updatedAt)}</small>
              </li>
            ))}
          </ul>
        </details>
      )}

      <details className="autofill-settings autopilot__settings">
        <summary>Autopilot settings</summary>
        <fieldset>
          <legend>Mode</legend>
          {(["off", "assist", "autopilot"] as AutopilotMode[]).map((mode) => (
            <label key={mode}>
              <input type="radio" name="autopilot-mode" checked={settings.mode === mode} onChange={() => chooseMode(mode)} />
              <span>{MODE_TEXT[mode]}<small>{mode === "off" ? "Nothing automatic." : mode === "assist" ? "Everything except pressing Submit." : "Also presses Submit when every check passes."}</small></span>
            </label>
          ))}
          {confirming && (
            <div className="autopilot__confirm" role="alertdialog" aria-labelledby="autopilot-confirm">
              <p id="autopilot-confirm"><strong>Autopilot submits job applications in your name.</strong> When a page passes every check (all required questions answered from your profile or saved answers, your résumé attached, no CAPTCHA, within your daily limit), it presses Submit without asking you first. Submitted applications can't be taken back.</p>
              <label><input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.currentTarget.checked)} /> I understand and want Autopilot to submit for me.</label>
              <div className="autopilot__actions">
                <button type="button" className="autofill-button autofill-button--small autofill-button--primary" disabled={!understood} onClick={() => { setConfirming(false); void change({ mode: "autopilot" }); }}>Turn on Autopilot</button>
                <button type="button" className="autofill-button autofill-button--small autofill-button--quiet" onClick={() => setConfirming(false)}>Cancel</button>
              </div>
            </div>
          )}
        </fieldset>

        <fieldset>
          <legend>Answers</legend>
          <label><input type="checkbox" checked={settings.allowAiDrafts} onChange={(e) => void change({ allowAiDrafts: e.currentTarget.checked })} />
            <span>Let AI answer open questions<small>Required questions with no saved answer get an answer drafted from your profile facts (needs “Use AI” in Autofill settings). Off: Autopilot pauses and asks you.</small></span></label>
          <label><input type="radio" name="eeo" checked={settings.eeoFallback === "decline"} onChange={() => void change({ eeoFallback: "decline" })} />
            <span>Voluntary EEO questions: choose “decline to answer”<small>When you have no saved answer for gender, race, veteran or disability questions.</small></span></label>
          <label><input type="radio" name="eeo" checked={settings.eeoFallback === "pause"} onChange={() => void change({ eeoFallback: "pause" })} />
            <span>Voluntary EEO questions: pause and ask me</span></label>
        </fieldset>

        <StandingAnswers answers={answers} onChange={onAnswersChange} />

        <fieldset>
          <legend>Standing consents</legend>
          <p className="autofill-reason">Declarations are ticked only when you've agreed to that kind here. Anything else pauses for you.</p>
          {CONSENTS.map((c) => (
            <label key={c.key}><input type="checkbox" checked={settings.consents[c.key]} onChange={(e) => void change({ consents: { ...settings.consents, [c.key]: e.currentTarget.checked } })} />
              <span>{c.title}<small>{c.text}</small></span></label>
          ))}
        </fieldset>

        <fieldset>
          <legend>Limits</legend>
          <div className="autopilot__grid">
            <span>Automatic submissions per day</span>
            <input type="number" min={0} max={200} value={settings.dailyCap} onChange={(e) => void change({ dailyCap: Number(e.currentTarget.value) })} />
            <span>Seconds between submissions</span>
            <input type="number" min={0} max={3600} value={settings.minGapSeconds} onChange={(e) => void change({ minGapSeconds: Number(e.currentTarget.value) })} />
            <span>Most pages per application</span>
            <input type="number" min={1} max={40} value={settings.maxSteps} onChange={(e) => void change({ maxSteps: Number(e.currentTarget.value) })} />
          </div>
        </fieldset>

        <fieldset>
          <legend>Sites</legend>
          <label style={{ display: "block" }}>Never run on (one site per line)
            <textarea rows={2} defaultValue={settings.blockedHosts.join("\n")} key={`b-${settings.blockedHosts.join()}`} onBlur={(e) => void change({ blockedHosts: linesOf(e.currentTarget.value) })} /></label>
          <label style={{ display: "block" }}>Submit only on these sites (empty = any site; others run as Assist)
            <textarea rows={2} defaultValue={settings.submitAllowlist.join("\n")} key={`a-${settings.submitAllowlist.join()}`} onBlur={(e) => void change({ submitAllowlist: linesOf(e.currentTarget.value) })} /></label>
          <p className="autofill-reason">Autopilot needs Chrome's permission to read a site. Without it, the run pauses and tells you; press Scan once on that site and choose Allow.</p>
        </fieldset>
      </details>
    </section>
  );
}

/** Saved answers for eligibility and EEO questions (kept with your other saved answers, on this device). */
function StandingAnswers({ answers, onChange }: { answers: SavedAnswer[]; onChange(next: SavedAnswer[]): void }) {
  const current = (question: string) => findStandingAnswer(answers, { id: question, label: question, question, inputType: "text", kind: "text", required: false, hasValue: false })?.value ?? "";
  return (
    <fieldset>
      <legend>Eligibility &amp; EEO answers</legend>
      <p className="autofill-reason">Autopilot never guesses these. Save the answers you want used; leave blank to be asked (or, for EEO, to decline).</p>
      <div className="autopilot__grid">
        {STANDING_QUESTIONS.map((s) => (
          <label key={s.topic} style={{ display: "contents" }}>
            <span>{s.question}</span>
            <input type="text" placeholder={s.hint} defaultValue={current(s.question)} key={`${s.topic}-${current(s.question)}`}
              onBlur={(e) => {
                const value = e.currentTarget.value.trim();
                if (value === current(s.question)) return;
                if (!value) { onChange(answers.filter((a) => !(findStandingAnswer([a], { id: "x", label: s.question, question: s.question, inputType: "text", kind: "text", required: false, hasValue: false })))); return; }
                onChange(upsertAnswers(answers, [{ question: s.question, answer: value }]));
              }} />
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export default AutopilotPanel;
