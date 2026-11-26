import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import type { ResumeProfile } from "@rezume/contracts";
import {
  extensionRuntime, fieldLabel, flattenProfile, isScanResponse, mapFields, MISSING_PREFIX, scannedFileFields,
  type AutofillCandidate, type SavedAnswer, type ScannedField, type ScanResponse,
} from "./chrome-api";
import { ResumeChooser } from "../library/ResumeChooser";
import type { AttachResumeResult, FileFieldDescriptor, ResumeVersion, StoredResumeFile } from "../library/types";
import { DEFAULT_SETTINGS, loadAnswers, loadSettings, saveAnswers, saveSettings, upsertAnswers, type AutofillSettings } from "./answers";
import { NewQuestions } from "./NewQuestions";
import { computeNewQuestions } from "./new-questions";
import { AiError, classifiableFields, classifyUnknownFields, mappingsToCandidates, requestDraft } from "./ai";
import type { NewQuestion } from "./new-questions";
import { ApplicationsSummary, JobCard, type PageJob } from "../application/Journey";
import { jobFit } from "../application/jobFit";
import { getJobSkills } from "../application/jobSkills";
import { forgetLearned, learnFromUserValues, NO_LEARN_HOSTS_KEY, setLearningOff } from "./learn";
import { collectValues, hostOf, learnedNoteText, type LearnedNote } from "../journey/learning";
import type { CountryContext } from "./countrySets";
import { loadApplications, markSubmitted, postingKey, removeApplication, saveApplications, setNotes, setOutcome, submitManually, upsertApplication, type ApplicationRecord } from "../application/tracker";
import { friendlyConnectionError, isStaleBuild, PANEL_BUILD } from "./connection";
import { isSensitiveQuestion, markWrong, recordCorrection } from "./corrections";
import type { AnswerSource, ContinueResult, OpenApplicationResult, UserEdit } from "./contracts";
import { AutopilotPanel } from "../bot/AutopilotPanel";
import type { AutopilotMode } from "../bot/contracts";
import { COUNTRY_SETS_KEY, type JobSkills, type QuestionCell, type UserValue } from "../journey/contracts";
import { INITIAL_JOURNEY, journeyReducer, totalFilled, type PrimaryActionId } from "../journey/journeyState";
import { tailorDecision } from "../journey/tailorGate";
import { cellsFromScan, stateAfterFill } from "../journey/scanCells";
import { isFillProgressEvent, gridSummary } from "../journey/questionGrid";
import { jumpChipMessage, resolvedByUser, reviewView } from "../journey/reviewFlow";
import { answerRecap, completionStats, resumeDownload, shouldCelebrate, type RecapItem } from "../journey/completion";
import { countryFor, countryLine, normalizeSets } from "../journey/country";
import { autopilotEvents, formDetectedEvent } from "../journey/autopilotBridge";
import {
  CompletionCard, JourneyJobCard, QuestionGrid, ResumeFallback, ReviewQueueCard, SentMyselfBar, StatusCard, StepIndicator, TailorGateCard,
} from "../journey/JourneyView";
import "../../autofill.css";

interface AutofillPanelProps {
  profile: ResumeProfile;
  /** Job description pasted in the Tailor tab; used (trimmed) only for AI drafts the user asks for. */
  jobDescription?: string;
  /** "Use for tailoring": hand the job read from the page to the Tailor tab. */
  onUseJob?(job: { title: string; description: string }): void;
  /** Opens the Home view (Resume / Tailor / ATS), e.g. "Tailor a copy" or editing a profile fact. */
  onOpenHome?(tab: "resume" | "tailor" | "ats"): void;
}
type PanelStatus = "idle" | "scanning" | "thinking" | "filling" | "undoing";
type Skipped = { fieldId: string; reason: string };
type FillState = "pending" | "active" | "ok" | "failed";
type AttachOutcome = AttachResumeResult & { fileName: string; fieldLabel: string; fieldId: string };
/** A field the extension filled and verified, with where the value came from. */
type FilledEntry = { fieldId: string; label: string; value: string; source: AnswerSource; reason: string; page: number };
type EditRow = UserEdit & { label: string; source?: AnswerSource; reason?: string; done?: string };
const MAX_PAGES = 10;
const wait = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

/** Asks the page to press its single Next/Continue control. Never throws; a refusal carries the page's reason. */
async function continueOnPage(): Promise<ContinueResult> {
  const runtime = extensionRuntime();
  if (!runtime) return { ok: false, reason: "Open this panel from the installed Chrome extension." };
  try {
    const raw = (await runtime.sendMessage({ type: "RJF_CONTINUE_ACTIVE_TAB" })) as Record<string, unknown> | undefined;
    if (raw?.ok === true) return { ok: true, clicked: typeof raw.clicked === "string" ? raw.clicked : undefined };
    return { ok: false, reason: typeof raw?.reason === "string" ? raw.reason : typeof raw?.error === "string" ? raw.error : "The page did not move on. Click Next yourself." };
  } catch (error) { return { ok: false, reason: friendlyConnectionError(error) }; }
}

/** Asks the page to press the posting's Apply control (to open the form only). Never throws. */
async function openOnPage(): Promise<OpenApplicationResult> {
  const runtime = extensionRuntime();
  if (!runtime) return { ok: false, reason: "Open this panel from the installed Chrome extension." };
  try {
    const raw = (await runtime.sendMessage({ type: "RJF_OPEN_APPLICATION_ACTIVE_TAB" })) as Record<string, unknown> | undefined;
    if (raw?.ok === true) return { ok: true, clicked: typeof raw.clicked === "string" ? raw.clicked : undefined, navigating: raw.navigating === true };
    return { ok: false, alreadyOpen: raw?.alreadyOpen === true, reason: typeof raw?.reason === "string" ? raw.reason : typeof raw?.error === "string" ? raw.error : "Could not open the application. Press Apply yourself." };
  } catch (error) { return { ok: false, reason: friendlyConnectionError(error) }; }
}

const SOURCE_LABEL: Record<AutofillCandidate["source"], string> = { profile: "Profile", answer: "Saved answer", ai: "AI" };

function send(message: Record<string, unknown>): Promise<Record<string, unknown>> {
  const runtime = extensionRuntime();
  if (!runtime) return Promise.reject(new Error("Open this panel from the installed Chrome extension to work with the active tab."));
  return runtime.sendMessage(message).catch((error: unknown) => { throw new Error(friendlyConnectionError(error)); }).then((result) => {
    if (!result || typeof result !== "object") throw new Error("The page did not return a usable response. Refresh it, then scan again.");
    const record = result as Record<string, unknown>;
    if (record.ok === false) throw new Error(typeof record.error === "string" ? record.error : "The page could not be reached.");
    return record;
  });
}

/** Sends the exact stored résumé bytes to the chosen upload field. Never throws; failures come back as manual fallbacks. */
async function attachToPage(fieldId: string, file: StoredResumeFile): Promise<AttachResumeResult> {
  const runtime = extensionRuntime();
  if (!runtime) return { ok: false, manual: true, reason: "Open this panel from the installed Chrome extension to attach files." };
  try {
    const raw = await runtime.sendMessage({ type: "RJF_ATTACH_RESUME_ACTIVE_TAB", fieldId, file: { fileName: file.fileName, mimeType: file.mimeType, dataBase64: file.dataBase64 } });
    const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    if (r.ok === true) return { ok: true, attachedName: typeof r.attachedName === "string" ? r.attachedName : file.fileName, reason: typeof r.reason === "string" ? r.reason : undefined };
    const reason = typeof r.reason === "string" ? r.reason : typeof r.error === "string" ? r.error : "The page did not confirm the file.";
    return { ok: false, manual: true, reason };
  } catch (error) {
    return { ok: false, manual: true, reason: friendlyConnectionError(error) };
  }
}

/** Lets the user save the exact selected file, to attach it themselves when the site blocks automatic attachment. */
function saveCopy(file: StoredResumeFile) {
  const binary = atob(file.dataBase64);
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: file.mimeType }));
  const link = document.createElement("a");
  link.href = url; link.download = file.fileName; link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 10000);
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

export function AutofillPanel({ profile, jobDescription = "", onUseJob, onOpenHome }: AutofillPanelProps) {
  const [status, setStatus] = useState<PanelStatus>("idle");
  const [fields, setFields] = useState<ScannedField[]>([]);
  const [candidates, setCandidates] = useState<AutofillCandidate[]>([]);
  const [skipped, setSkipped] = useState<Skipped[]>([]);
  const [pageTitle, setPageTitle] = useState("");
  const [notice, setNotice] = useState("Open an application page, then scan it. Nothing on the page changes until you choose Fill.");
  const [stale, setStale] = useState(false);
  useEffect(() => {
    // A background worker from an older build answers with old code (or not at all); offer a one-click reload.
    if (!extensionRuntime() || PANEL_BUILD === "dev") return;
    void send({ type: "RJF_PING_BACKGROUND" }).then((r) => setStale(isStaleBuild(r.build)), () => setStale(true));
  }, []);
  const [answers, setAnswers] = useState<SavedAnswer[]>([]);
  const [settings, setSettings] = useState<AutofillSettings>(DEFAULT_SETTINGS);
  const [detected, setDetected] = useState(0);
  const [progress, setProgress] = useState<Record<string, FillState>>({});
  const [failures, setFailures] = useState<Record<string, string>>({});
  const [filledCount, setFilledCount] = useState(0);
  const [finished, setFinished] = useState(false);
  const [captured, setCaptured] = useState<Array<{ fieldId: string; question: string; value: string; keep: boolean }>>([]);
  const stopRef = useRef(false);
  const detectedRef = useRef(0);
  const [postingCheck, setPostingCheck] = useState(0);
  /** Postings where Apply was already pressed (or refused) in this panel session, so it is never repeated. */
  const openTried = useRef(new Set<string>());
  const [aiNote, setAiNote] = useState<{ state: "thinking" | "unavailable"; text: string } | undefined>();
  const scanGen = useRef(0);
  const [fileFields, setFileFields] = useState<FileFieldDescriptor[]>([]);
  const [resume, setResume] = useState<ResumeVersion | undefined>();
  const [fileTarget, setFileTarget] = useState("");
  const [attaching, setAttaching] = useState(false);
  const [attachOutcome, setAttachOutcome] = useState<AttachOutcome | undefined>();
  const [pageJob, setPageJob] = useState<PageJob | undefined>();
  const [applications, setApplications] = useState<ApplicationRecord[]>([]);
  const [watch, setWatch] = useState<"idle" | "watching" | "sent">("idle");
  const [watchUrl, setWatchUrl] = useState("");
  const [filledLog, setFilledLog] = useState<FilledEntry[]>([]);
  const [edits, setEdits] = useState<EditRow[] | undefined>();
  /** Autopilot's mode; while it is on, Autopilot (in the background) does the automatic scan / Apply press, not this panel. */
  const [autopilotMode, setAutopilotMode] = useState<AutopilotMode | undefined>();
  const manualAuto = autopilotMode === "off";
  // Job skills (#1): cached per posting, extracted locally (the hosted API is used only when the user turned AI on).
  const [jobSkills, setJobSkills] = useState<{ url: string; skills: JobSkills } | undefined>();
  const skillsForJob = pageJob && jobSkills?.url === pageJob.url ? jobSkills.skills : undefined;
  const fit = useMemo(() => (pageJob ? jobFit(profile, pageJob.description, skillsForJob) : undefined), [pageJob, profile, skillsForJob]);
  // ---------- v0.12 journey (#15) ----------
  const [journey, dispatch] = useReducer(journeyReducer, INITIAL_JOURNEY);
  const journeyRef = useRef(journey);
  journeyRef.current = journey;
  const fillStarted = useRef(0);
  const [countrySets, setCountrySets] = useState<ReturnType<typeof normalizeSets>>([]);
  const [savedThisApp, setSavedThisApp] = useState(0);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [editQuestion, setEditQuestion] = useState<{ question: string; n: number } | undefined>();
  const chipOn = useRef(false);
  const decision = useMemo(() => tailorDecision(fit), [fit]);
  const country = useMemo(() => countryFor(pageJob, countrySets), [pageJob, countrySets]);
  /** Country answer sets (#4) used when matching saved answers: the job's country wins over generic answers. */
  const countryCtx = useMemo<CountryContext | undefined>(() => (country?.hasAnswers ? { sets: Object.fromEntries(countrySets.map((set) => [set.country, set])), country: country.country } : undefined), [country, countrySets]);

  useEffect(() => {
    void loadAnswers().then(setAnswers);
    void loadSettings().then(setSettings);
    void loadApplications().then(setApplications);
    const runtime = (globalThis as typeof globalThis & { chrome?: { runtime?: { onMessage?: { addListener(l: (m: Record<string, unknown>) => void): void; removeListener(l: (m: Record<string, unknown>) => void): void } } } }).chrome?.runtime;
    const listener = (message: Record<string, unknown>) => {
      const opened = formDetectedEvent(message);
      if (opened) dispatch(opened);
      // Live per-field progress from the page engine (RJF_FILL_PROGRESS, #6).
      if (isFillProgressEvent(message)) dispatch({ type: "fill_progress", fieldId: message.fieldId, question: message.question, state: message.state, source: message.source, elapsedMs: message.elapsedMs });
      if (message.type === "RJF_AUTOPILOT_UPDATE" && message.active !== false) {
        for (const event of autopilotEvents(message.run as Parameters<typeof autopilotEvents>[0])) dispatch(event);
      }
      if (message.type === "RJF_FORM_DETECTED") {
        const count = typeof message.count === "number" ? message.count : 0;
        setDetected(count); detectedRef.current = count;
        // A page in the active tab with no form yet: maybe a job posting whose Apply button opens the form.
        if (count === 0 && message.active === true) setPostingCheck((n) => n + 1);
      }
      if (message.type === "RJF_STOP_REQUESTED") stopRef.current = true; // "Stop" on the page's status pill
    };
    runtime?.onMessage?.addListener(listener);
    // Country answer sets (#4, written by the answers feature): only read here to show which country we fill for.
    try {
      const storage = (globalThis as typeof globalThis & { chrome?: { storage?: { local?: { get(k: string): Promise<Record<string, unknown>> } } } }).chrome?.storage?.local;
      void storage?.get(COUNTRY_SETS_KEY).then((r) => setCountrySets(normalizeSets(r?.[COUNTRY_SETS_KEY]))).catch(() => undefined);
    } catch { /* no storage outside the extension */ }
    return () => runtime?.onMessage?.removeListener(listener);
  }, []);

  useEffect(() => {
    if (!pageJob?.description) return;
    let cancelled = false;
    const local = (globalThis as typeof globalThis & { chrome?: { storage?: { local?: { get(k: string): Promise<Record<string, unknown>>; set(v: Record<string, unknown>): Promise<void> } } } }).chrome?.storage?.local;
    void getJobSkills({ url: pageJob.url, text: pageJob.description, title: pageJob.title }, local ? { storage: local } : {})
      .then((skills) => { if (!cancelled) setJobSkills({ url: pageJob.url, skills }); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [pageJob]);

  // Keyword highlights (#2): skills the job names, marked in the posting itself (matched vs missing from your résumé).
  const [keywordsShown, setKeywordsShown] = useState(false);
  const [keywordNote, setKeywordNote] = useState("");
  useEffect(() => { setKeywordsShown(false); setKeywordNote(""); }, [pageJob?.url]);
  async function toggleKeywords() {
    try {
      if (keywordsShown) { await send({ type: "RJF_CLEAR_KEYWORDS_ACTIVE_TAB" }); setKeywordsShown(false); setKeywordNote(""); return; }
      const r = await send({ type: "RJF_HIGHLIGHT_KEYWORDS_ACTIVE_TAB", matched: fit?.matched ?? [], missing: fit?.missing ?? [] });
      if (r.ok === false) { setKeywordNote("This page can't show highlights."); return; }
      setKeywordsShown(true);
      setKeywordNote(`${Number(r.matchedHits ?? 0)} on your résumé · ${Number(r.missingHits ?? 0)} missing`);
    } catch { setKeywordNote("This page can't show highlights."); }
  }

  // Silent learning (#9): values the user types are collected while they work on a page and learned once, when they
  // leave it (Next, their own Submit, another job). Sensitive questions, secrets and "don't learn here" sites never.
  const typedValues = useRef(new Map<string, UserValue>());
  const [learned, setLearned] = useState<{ note: LearnedNote; ids: string[]; restore: Array<{ id: string; previous?: SavedAnswer }> } | undefined>();
  async function readTypedValues() {
    try {
      const r = await send({ type: "RJF_USER_VALUES_ACTIVE_TAB" });
      if (Array.isArray(r.values)) typedValues.current = collectValues(typedValues.current, r.values as UserValue[]);
      return Array.isArray(r.values) ? r.values as UserValue[] : [];
    } catch { return []; }
  }
  async function learnNow() {
    const values = [...typedValues.current.values()];
    typedValues.current = new Map();
    if (!values.length) return;
    try {
      const storage = (globalThis as typeof globalThis & { chrome?: { storage?: { local?: { get(k: string): Promise<Record<string, unknown>> } } } }).chrome?.storage?.local;
      const off = await storage?.get(NO_LEARN_HOSTS_KEY).then((x) => x?.[NO_LEARN_HOSTS_KEY]).catch(() => undefined);
      const host = hostOf(journeyRef.current.job?.url);
      const current = await loadAnswers();
      const result = learnFromUserValues(current, values, new Date(), { host, offHosts: Array.isArray(off) ? off as string[] : [] });
      if (!result.saved.length) return;
      setAnswers(result.answers); await saveAnswers(result.answers);
      setSavedThisApp((n) => n + result.saved.length);
      setLearned((prev) => ({
        note: { count: (prev?.note.count ?? 0) + result.saved.length, host, questions: [...(prev?.note.questions ?? []), ...result.saved.map((a) => a.question)] },
        ids: [...(prev?.ids ?? []), ...result.saved.map((a) => a.id)],
        restore: [...(prev?.restore ?? []), ...result.saved.map((a) => ({ id: a.id, previous: a.previous }))],
      }));
    } catch { /* learning is best effort */ }
  }
  async function undoLearned(stopHere = false) {
    if (!learned) return;
    const next = forgetLearned(await loadAnswers(), learned.ids, learned.restore);
    setAnswers(next); await saveAnswers(next);
    setSavedThisApp((n) => Math.max(0, n - learned.ids.length));
    if (stopHere && learned.note.host) {
      try {
        const storage = (globalThis as typeof globalThis & { chrome?: { storage?: { local?: { get(k: string): Promise<Record<string, unknown>>; set(v: Record<string, unknown>): Promise<void> } } } }).chrome?.storage?.local;
        const off = await storage?.get(NO_LEARN_HOSTS_KEY).then((x) => x?.[NO_LEARN_HOSTS_KEY]).catch(() => undefined);
        await storage?.set({ [NO_LEARN_HOSTS_KEY]: setLearningOff(Array.isArray(off) ? off as string[] : [], learned.note.host, true) });
      } catch { /* storage unavailable */ }
    }
    setLearned(undefined);
  }
  // While the user is on the page after a fill (review / their move), keep the latest values they typed.
  useEffect(() => {
    if (journey.stage !== "your_move") return;
    const timer = window.setInterval(() => { void readTypedValues(); }, 3000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [journey.stage]);
  // Leaving the page by their own Submit: learn what was collected (the page itself may already be gone).
  useEffect(() => { if (journey.stage === "submitted") void learnNow(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [journey.stage]);
  // Another job: learn what was typed on the previous one, then start a fresh note.
  const learnJob = useRef<string | undefined>(undefined);
  useEffect(() => {
    const url = journey.job?.url;
    if (learnJob.current && url !== learnJob.current) void learnNow().then(() => setLearned(undefined));
    learnJob.current = url;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [journey.job?.url]);

  // Journey: the job on the page and its fit feed the stage machine.
  useEffect(() => {
    if (!pageJob) return;
    dispatch({ type: "job_detected", job: { title: pageJob.title, company: pageJob.company, url: pageJob.url, description: pageJob.description, ...(pageJob.location ? { location: pageJob.location } : {}) } });
  }, [pageJob]);
  useEffect(() => { if (pageJob && fit) dispatch({ type: "fit_ready", fit }); }, [pageJob, fit]);
  // A new application starts its own "answers saved" count.
  useEffect(() => { setSavedThisApp(0); }, [journey.job?.url]);

  // Review (#8): notice answers the user types on the page, and keep the on-page chip on the current item.
  const review = useMemo(() => reviewView(journey.cells, journey.skipped), [journey.cells, journey.skipped]);
  useEffect(() => {
    if (journey.stage !== "review") return;
    const timer = window.setInterval(async () => {
      try {
        const values = await readTypedValues();
        for (const fieldId of resolvedByUser(reviewView(journeyRef.current.cells, journeyRef.current.skipped).queue, values)) dispatch({ type: "review_resolved", fieldId, how: "answered" });
      } catch { /* older page engine or page navigating: Skip / Stop still work */ }
    }, 2500);
    return () => window.clearInterval(timer);
  }, [journey.stage]);
  useEffect(() => {
    if (journey.stage !== "review") {
      if (chipOn.current) { chipOn.current = false; void send({ type: "RJF_JUMP_CHIP_CLEAR_ACTIVE_TAB" }).catch(() => undefined); }
      return;
    }
    if (!chipOn.current) return; // the chip appears after the first "Go to field"; then it follows the queue
    const message = jumpChipMessage(review);
    if (message) void send(message).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [journey.stage, review.current?.fieldId, review.remaining]);

  // After a fill, watch for the confirmation the site shows once the USER submits. Polls the page (local check only).
  useEffect(() => {
    if (watch !== "watching" || !watchUrl) return;
    let host = "";
    try { host = new URL(watchUrl).hostname; } catch { return; }
    let baseline: boolean | undefined;
    let cancelled = false;
    const started = Date.now();
    const timer = window.setInterval(async () => {
      if (cancelled) return;
      if (Date.now() - started > 20 * 60_000) { setWatch("idle"); return; }
      try {
        const r = await send({ type: "RJF_SUBMISSION_ACTIVE_TAB" });
        if (r.host !== host) return; // another site is in front; keep waiting
        if (baseline === undefined) { baseline = r.confirmed === true; return; }
        // A confirmation counts if it appeared after we started watching, or follows a submit the user clicked.
        if (r.confirmed === true && (!baseline || r.submitSeen === true)) {
          setWatch("sent");
          dispatch({ type: "submitted", method: "site" });
          setApplications((list) => { const next = markSubmitted(list, watchUrl); void saveApplications(next); return next; });
          pageStatus({ text: "Application sent ✓", tone: "ok" });
          setNotice("The site confirmed your application. It’s logged under Applications.");
        }
      } catch { /* page is navigating; try again */ }
    }, 3000);
    return () => { cancelled = true; window.clearInterval(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watch, watchUrl]);

  const busy = status !== "idle";
  const selected = candidates.filter((c) => c.selected && c.value.trim());
  const profileKeys = useMemo(() => new Set(candidates.filter((c) => c.source === "profile").map((c) => c.fieldId)), [candidates]);

  useEffect(() => {
    if (!fields.length) return;
    void send({ type: "RJF_HIGHLIGHT_ACTIVE_TAB", fields: candidates.map((c) => ({ fieldId: c.fieldId, confidence: c.confidence, selected: c.selected })) }).catch(() => undefined);
  }, [candidates, fields.length]);

  async function aiSuggestions(scanned: ScannedField[], mapped: AutofillCandidate[], left: Skipped[]): Promise<AutofillCandidate[]> {
    const unsure = classifiableFields(scanned, left);
    if (!settings.useAi || !unsure.length) return [];
    const mappings = await classifyUnknownFields(unsure);
    return mappingsToCandidates(mappings, unsure, new Set(mapped.map((c) => c.fieldId)), profile);
  }

  /** Runs AI matching after rules-only results are already on screen. Failures leave a note and a Retry button. */
  async function runAi(scanned: ScannedField[], mapped: AutofillCandidate[], left: Skipped[]) {
    const gen = scanGen.current;
    if (!settings.useAi || !classifiableFields(scanned, left).length) { setAiNote(undefined); return; }
    setAiNote({ state: "thinking", text: "Asking AI about questions the rules could not place (question text only)…" });
    try {
      const extra = await aiSuggestions(scanned, mapped, left);
      if (gen !== scanGen.current) return; // a newer scan replaced these results
      setAiNote(undefined);
      if (!extra.length) return;
      const ids = new Set(extra.map((e) => e.fieldId));
      setCandidates((current) => [...current, ...extra.filter((e) => !current.some((c) => c.fieldId === e.fieldId))]);
      setSkipped((current) => current.filter((x) => !ids.has(x.fieldId)));
      setNotice(`AI added ${extra.length} suggestion${extra.length === 1 ? "" : "s"} (not ticked — check each before filling).`);
    } catch (error) {
      if (gen !== scanGen.current) return;
      setAiNote({ state: "unavailable", text: `AI unavailable — showing rules-only results. ${error instanceof Error ? error.message : ""}`.trim() });
    }
  }

  async function draftFor(q: NewQuestion): Promise<{ answer: string; note?: string; blockReason?: string }> {
    const field = fields.find((f) => f.id === q.fieldId) as (ScannedField & { maxLength?: number }) | undefined;
    try {
      let job = jobDescription.trim();
      if (!job) { // only on this Draft click, and only when the Tailor tab has no job description
        try { const page = await send({ type: "RJF_PAGE_TEXT_ACTIVE_TAB" }); job = typeof page.text === "string" ? page.text.slice(0, 4000) : ""; } catch { job = ""; }
      }
      const result = await requestDraft({ question: q.question, profile, jobDescription: job, maxLength: field?.maxLength });
      if (!result.answer) return { answer: "", note: result.warnings[0] ?? "AI could not draft this from your profile. Please answer it yourself." };
      return {
        answer: result.answer,
        note: "AI draft from your profile facts — edit it, then Save & fill or Save only.",
        ...(result.warnings.length ? { blockReason: `Edit this draft before saving: ${result.warnings.join(" ")}` } : {}),
      };
    } catch (error) {
      return { answer: "", note: error instanceof AiError || error instanceof Error ? error.message : "AI drafting is unavailable right now." };
    }
  }

  /** Reads title/company/description of the job on the active page (local only). */
  /** `quiet` is for the automatic read after a form is detected: it never replaces the panel notice. */
  async function readJob(quiet = false) {
    try {
      const result = await send({ type: "RJF_JOB_INFO_ACTIVE_TAB" });
      const job = result.job as PageJob | undefined;
      if (job && (job.title || job.description)) setPageJob(job);
      else if (!quiet) setNotice("No job details found on this page. Paste the description in the Tailor tab instead.");
    } catch (error) { if (!quiet) setNotice(error instanceof Error ? error.message : "Could not read this page."); }
  }

  const pageStatus = (payload: Record<string, unknown>) => void send({ type: "RJF_PAGE_STATUS_ACTIVE_TAB", ...payload }).catch(() => undefined);

  function updateApplications(change: (list: ApplicationRecord[]) => ApplicationRecord[]) {
    setApplications((list) => { const next = change(list); void saveApplications(next); return next; });
  }

  function track(filled: number, leftForYou?: number) {
    const job = pageJob;
    void send({ type: "RJF_JOB_INFO_ACTIVE_TAB" }).catch(() => ({})).then((r) => {
      const info = (r as { job?: PageJob }).job ?? job;
      if (!info?.url) return;
      setApplications((list) => {
        const next = upsertApplication(list, { url: info.url, title: info.title, company: info.company, resumeVersionId: resume?.id, resumeName: resume?.name, filledCount: filled, leftForYou });
        void saveApplications(next);
        return next;
      });
      setWatchUrl(info.url);
    });
  }
  /** Puts a scan result on screen (fields, upload fields, rules suggestions; AI runs after) and returns the mapping. */
  function applyScan(result: ScanResponse) {
    setFields(result.fields);
    const files = scannedFileFields(result);
    setFileFields(files); setAttachOutcome(undefined);
    setFileTarget(files.find((f) => f.looksLikeResume)?.id ?? (files.length === 1 ? files[0].id : ""));
    setPageTitle(typeof result.pageTitle === "string" ? result.pageTitle : "Current page");
    const mapping = mapFields(result.fields, profile, answers, countryCtx);
    setCandidates(mapping.candidates); setSkipped(mapping.skipped);
    dispatch({ type: "questions_read", cells: cellsFromScan(result.fields, mapping.candidates as AutofillCandidate[], mapping.skipped, files) });
    scanGen.current += 1;
    void runAi(result.fields, mapping.candidates, mapping.skipped); // AI is optional and never blocks rules-only results
    return { fields: result.fields, candidates: mapping.candidates as AutofillCandidate[], skipped: mapping.skipped as Skipped[] };
  }

  async function scan(reveal = true) {
    if (reveal) await ensureSiteAccess(); // must be the first await after the click
    setStatus("scanning"); setFinished(false); setProgress({}); setFailures({}); setCaptured([]); setEdits(undefined);
    setNotice(reveal ? "Scrolling through the whole page and reading every question…" : "Reading the questions on this page…");
    try {
      const result = await send({ type: "RJF_SCAN_ACTIVE_TAB", reveal });
      if (!isScanResponse(result)) throw new Error("This page does not expose a supported form.");
      const { candidates: all } = applyScan(result);
      const ready = all.filter((c) => c.selected).length;
      setNotice(all.length
        ? `${all.length} suggestion${all.length === 1 ? "" : "s"} (${ready} ready to fill). Review them, then Fill.`
        : "No profile details or saved answers match this page yet. Fill it yourself, then use “Remember my answers”.");
    } catch (error) {
      setFields([]); setCandidates([]); setSkipped([]); setAiNote(undefined); scanGen.current += 1;
      setFileFields([]); setFileTarget(""); setAttachOutcome(undefined);
      setNotice(error instanceof Error ? error.message : "Could not scan this page.");
    } finally { setStatus("idle"); }
  }

  // Auto-detected application: read the page (without scrolling it) so suggestions are ready.
  useEffect(() => {
    if (detected > 0 && status === "idle" && !fields.length && settings.autoDetect) { if (manualAuto) void scan(false); if (!pageJob) void readJob(true); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detected]);

  // Job posting without a form: press its Apply button (opt-out setting), then the form is scanned when it appears.
  useEffect(() => {
    if (!postingCheck || !manualAuto || !settings.autoDetect || !settings.autoOpenApply || status !== "idle" || fields.length) return;
    void autoOpenApplication();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [postingCheck]);

  async function autoOpenApplication() {
    let job: PageJob | undefined;
    try { job = (await send({ type: "RJF_JOB_INFO_ACTIVE_TAB" })).job as PageJob | undefined; } catch { return; }
    // Only on a page that reads like one job posting, and only once per posting.
    if (!job?.url || (job.description ?? "").length < 300) return;
    const key = postingKey(job.url);
    if (openTried.current.has(key)) return;
    openTried.current.add(key);
    if (job.title || job.description) setPageJob(job);
    const result = await openOnPage();
    if (!result.ok) {
      if (!result.alreadyOpen && result.reason) setNotice(result.reason);
      return;
    }
    setNotice(`Pressed “${result.clicked ?? "Apply"}” to open the application. I’ll read the form as soon as it appears; nothing is filled until you choose Fill, and you submit it yourself.`);
    pageStatus({ text: "Opening the application…", tone: "work" });
    if (result.navigating) return; // the new page is checked when it finishes loading
    for (let i = 0; i < 8 && detectedRef.current === 0; i++) {
      await wait(1000);
      await extensionRuntime()?.sendMessage({ type: "RJF_DETECT_ACTIVE_TAB" }).catch(() => undefined);
    }
    if (detectedRef.current === 0) setNotice(`Pressed “${result.clicked ?? "Apply"}”, but no application form appeared yet. If the site asks you to sign in or choose an option, do that, then press Scan.`);
  }

  function update(fieldId: string, patch: Partial<AutofillCandidate>) {
    setCandidates((current) => current.map((c) => (c.fieldId === fieldId ? { ...c, ...patch } : c)));
  }

  /** Fills one page's queue field by field (each verified by the page). */
  async function fillPage(queue: AutofillCandidate[], left: Skipped[], page: number, carried: number) {
    setProgress(Object.fromEntries(queue.map((c) => [c.fieldId, "pending" as FillState]))); setFailures({});
    let ok = 0;
    const doneOk = new Set<string>();
    const pageNote = page > 1 ? `Page ${page}: ` : "";
    for (const candidate of queue) {
      if (stopRef.current) break;
      setProgress((p) => ({ ...p, [candidate.fieldId]: "active" }));
      const question = candidate.label.split(" · ")[0];
      dispatch({ type: "fill_progress", fieldId: candidate.fieldId, question, state: "filling", source: candidate.source, elapsedMs: Date.now() - fillStarted.current });
      setNotice(`${pageNote}Filling ${ok + 1} of ${queue.length}: ${candidate.label.slice(0, 60)}`);
      pageStatus({ text: `${pageNote}Filling ${ok + 1} of ${queue.length}`, done: ok, total: queue.length, stoppable: true, tone: "work" });
      try {
        const result = await send({ type: "RJF_FILL_ACTIVE_TAB", fields: [{ fieldId: candidate.fieldId, value: candidate.value, key: candidate.factKey }], final: false });
        const outcome = (Array.isArray(result.results) ? result.results[0] : undefined) as { ok?: boolean; reason?: string } | undefined;
        if (outcome?.ok) {
          ok += 1; doneOk.add(candidate.fieldId); setProgress((p) => ({ ...p, [candidate.fieldId]: "ok" }));
          dispatch({ type: "fill_progress", fieldId: candidate.fieldId, question, state: stateAfterFill(candidate, true, candidate.required), source: candidate.source, elapsedMs: Date.now() - fillStarted.current });
          setFilledLog((log) => [...log.filter((e) => e.fieldId !== candidate.fieldId),
            { fieldId: candidate.fieldId, label: candidate.label, value: candidate.value, source: candidate.source, reason: candidate.reason, page }]);
        } else {
          setProgress((p) => ({ ...p, [candidate.fieldId]: "failed" })); setFailures((f) => ({ ...f, [candidate.fieldId]: outcome?.reason ?? "Could not fill." }));
          dispatch({ type: "fill_progress", fieldId: candidate.fieldId, question, state: stateAfterFill(candidate, false, candidate.required), elapsedMs: Date.now() - fillStarted.current });
        }
      } catch (error) {
        setProgress((p) => ({ ...p, [candidate.fieldId]: "failed" }));
        dispatch({ type: "fill_progress", fieldId: candidate.fieldId, question, state: stateAfterFill(candidate, false, candidate.required), elapsedMs: Date.now() - fillStarted.current });
        setFailures((f) => ({ ...f, [candidate.fieldId]: error instanceof Error ? error.message : "Could not fill." }));
      }
    }
    let next = "";
    try { const done = await send({ type: "RJF_FINISH_FILL_ACTIVE_TAB" }); next = typeof done.nextRequiredLabel === "string" ? done.nextRequiredLabel : ""; } catch { /* page changed */ }
    const usedAnswers = new Set(queue.filter((c) => c.source === "answer" && doneOk.has(c.fieldId)).map((c) => c.reason));
    if (usedAnswers.size) {
      setAnswers((current) => {
        const updated = current.map((a) => (usedAnswers.has(`Saved answer to “${a.question}”`) ? { ...a, uses: (a.uses ?? 0) + 1 } : a));
        void saveAnswers(updated);
        return updated;
      });
    }
    setFilledCount(carried + ok);
    // Hand over: badges on the page and a "your turn" pill.
    const failedIds = queue.filter((c) => !doneOk.has(c.fieldId)).map((c) => c.fieldId);
    const needIds = [...new Set([...failedIds, ...left.filter((x) => !/excluded|already contains/.test(x.reason)).map((x) => x.fieldId)])];
    void send({ type: "RJF_MARK_ACTIVE_TAB", fields: [...[...doneOk].map((fieldId) => ({ fieldId, kind: "filled" })), ...needIds.map((fieldId) => ({ fieldId, kind: "needs" }))] }).catch(() => undefined);
    pageStatus(needIds.length ? { text: `Your turn: ${needIds.length} left — then submit it yourself`, tone: "you" } : { text: "Filled. Review it, then submit it yourself", tone: "ok" });
    return { ok, failed: failedIds.length, next };
  }

  /** Waits for the page after Next to show different questions, then puts its scan on screen. */
  async function waitForNextPage(previous: string) {
    for (let attempt = 0; attempt < 10 && !stopRef.current; attempt += 1) {
      await wait(attempt === 0 ? 1200 : 1000);
      try {
        const result = await send({ type: "RJF_SCAN_ACTIVE_TAB", reveal: true });
        if (!isScanResponse(result)) continue;
        const signature = result.fields.map((f) => `${f.id}:${f.question ?? f.label}`).join("|");
        if (signature && signature !== previous) return applyScan(result);
      } catch { /* still loading */ }
    }
    return undefined;
  }

  async function fillSelected() {
    stopRef.current = false;
    fillStarted.current = Date.now();
    setStatus("filling"); setFinished(false); setEdits(undefined); setFilledLog([]);
    let queue = selected;
    let left = skipped;
    let signature = fields.map((f) => `${f.id}:${f.question ?? f.label}`).join("|");
    let total = 0;
    let summary = "";
    for (let page = 1; ; page += 1) {
      const result = await fillPage(queue, left, page, total);
      total += result.ok;
      summary = `${stopRef.current ? "Stopped. " : ""}${page > 1 ? `Page ${page}: ` : ""}${result.ok} of ${queue.length} filled and checked${page > 1 ? ` (${total} across ${page} pages)` : ""}.${result.next ? ` Next required: “${result.next}”.` : ""}`;
      const verified = !stopRef.current && result.failed === 0 && !result.next;
      if (!settings.autoContinue) { summary += verified ? " Review the page. If the form has more pages: Click Next yourself, then Scan again." : " Review the page and submit it yourself."; break; }
      if (!verified) { summary += " Not moving on: finish this page yourself first."; break; }
      if (page >= MAX_PAGES) { summary += ` Stopped after ${MAX_PAGES} pages. Review and continue yourself.`; break; }
      await readTypedValues(); await learnNow();
      const moved = await continueOnPage();
      if (!moved.ok) { summary += ` ${moved.reason ?? "Not moving on."}`; break; }
      setNotice(`Clicked “${moved.clicked ?? "Next"}”. Reading the next page…`);
      pageStatus({ text: "Moving to the next page…", tone: "work" });
      const next = await waitForNextPage(signature);
      fillStarted.current = Date.now();
      if (!next) { summary += ` Clicked “${moved.clicked ?? "Next"}”, but no new questions appeared. Scan again when the next page has loaded.`; break; }
      signature = next.fields.map((f) => `${f.id}:${f.question ?? f.label}`).join("|");
      queue = next.candidates.filter((c) => c.selected && c.value.trim());
      left = next.skipped;
      if (!queue.length) { summary += ` Moved to page ${page + 1}: nothing there matches your profile or saved answers. Fill it yourself.`; break; }
    }
    setFinished(true); setStatus("idle");
    dispatch({ type: "fill_done", elapsedMs: Date.now() - fillStarted.current });
    if (total > 0) { track(total, left.length); setWatch("watching"); }
    setNotice(`${summary} You submit the application yourself.`);
  }

  async function undo() {
    setStatus("undoing");
    try {
      const result = await send({ type: "RJF_UNDO_ACTIVE_TAB" });
      const list = Array.isArray(result.results) ? result.results as Array<{ ok?: boolean; kept?: boolean }> : [];
      const reverted = list.filter((r) => r.ok).length;
      const kept = list.filter((r) => r.kept).length;
      setNotice(`${reverted} field${reverted === 1 ? "" : "s"} restored.${kept ? ` Kept your change in ${kept} field${kept === 1 ? "" : "s"} you edited yourself.` : ""}`);
      setFilledCount(0); setProgress({}); setFinished(false); setAttachOutcome(undefined); setFilledLog([]); setEdits(undefined);
      setWatch("idle"); pageStatus({ hide: true });
      dispatch({ type: "questions_read", cells: cellsFromScan(fields, candidates, skipped, fileFields) });
    } catch (error) { setNotice(error instanceof Error ? error.message : "Undo was unavailable."); }
    finally { setStatus("idle"); }
  }

  /** Attaches exactly the selected library version to the chosen upload field (explicit click only). */
  async function attachSelected() {
    const field = fileFields.find((f) => f.id === fileTarget);
    if (!resume || !field) return;
    const base = { fileName: resume.file.fileName, fieldLabel: field.label, fieldId: field.id };
    if (resume.status === "draft") { setAttachOutcome({ ...base, ok: false, reason: "Approve this draft in the library before attaching it." }); return; }
    setAttaching(true); setAttachOutcome(undefined);
    const result = await attachToPage(field.id, resume.file);
    setAttaching(false);
    setAttachOutcome({ ...base, ...result });
    if (result.ok) {
      dispatch({ type: "fill_progress", fieldId: field.id, question: field.label, state: "done", source: "resume" });
      setFilledCount((n) => n + 1);
      setFileFields((list) => list.map((f) => (f.id === field.id ? { ...f, currentFiles: [result.attachedName ?? resume.file.fileName] } : f)));
    }
  }

  async function goTo(fieldId: string) {
    try { await send({ type: "RJF_FOCUS_ACTIVE_TAB", fieldId }); } catch { setNotice("That field is no longer on the page. Rescan to refresh."); }
  }

  /** Lists fields we filled that the user has since changed or cleared. */
  async function checkChanges() {
    try {
      const result = await send({ type: "RJF_USER_EDITS_ACTIVE_TAB" });
      const list = (Array.isArray(result.edits) ? result.edits as UserEdit[] : []).map((e) => {
        const entry = filledLog.find((f) => f.fieldId === e.fieldId);
        return { ...e, label: entry?.label ?? (label(e.fieldId) || e.question), source: entry?.source, reason: entry?.reason };
      });
      setEdits(list);
      setNotice(list.length ? `You changed ${list.length} filled field${list.length === 1 ? "" : "s"}. Tell me which were wrong, or save your answer for next time.` : "No filled fields were changed on this page.");
    } catch (error) { setNotice(error instanceof Error ? error.message : "Could not check the page for changes."); }
  }

  function settleEdit(fieldId: string, done: string) { setEdits((list) => list?.map((e) => (e.fieldId === fieldId ? { ...e, done } : e))); }

  function markEditWrong(edit: EditRow) {
    if (edit.source === "profile") { settleEdit(edit.fieldId, "Came from your profile: update it in the Resume tab so it’s right next time."); return; }
    if (edit.source === "ai") { settleEdit(edit.fieldId, "Noted. AI suggestions aren’t saved, so it won’t be reused."); return; }
    let next = markWrong(answers, edit.question);
    if (next === answers && edit.reason) next = answers.filter((a) => edit.reason !== `Saved answer to “${a.question}”`);
    if (next.length === answers.length) { settleEdit(edit.fieldId, "No saved answer matched this question; nothing to remove."); return; }
    setAnswers(next); void saveAnswers(next);
    settleEdit(edit.fieldId, "Removed that saved answer; it won’t be suggested again.");
  }

  function saveEdit(edit: EditRow) {
    if (edit.kind === "cleared" || isSensitiveQuestion(edit.question)) return;
    const next = recordCorrection(answers, { question: edit.question, corrected: edit.current, source: edit.source ?? "answer" });
    if (next === answers) { settleEdit(edit.fieldId, "Not saved."); return; }
    setAnswers(next); void saveAnswers(next); setSavedThisApp((n) => n + 1);
    settleEdit(edit.fieldId, "Saved. Used for this question next time.");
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
    const kept = captured.filter((c) => c.keep);
    const updated = upsertAnswers(answers, kept.map((c) => ({ question: c.question, answer: c.value })));
    setAnswers(updated); await saveAnswers(updated); setCaptured([]); setSavedThisApp((n) => n + kept.length);
    setNotice(`Saved. ${updated.length} answer${updated.length === 1 ? "" : "s"} remembered in this browser; similar questions will be suggested next time.`);
  }

  const newQuestions = useMemo(() => computeNewQuestions(fields, candidates, skipped), [fields, candidates, skipped]);

  /** Save answers to new questions, move those fields into the suggestions list, and optionally fill them now. */
  async function saveNew(items: Array<{ fieldId: string; question: string; answer: string }>, fill: boolean) {
    const updated = upsertAnswers(answers, items.map((i) => ({ question: i.question, answer: i.answer })));
    setAnswers(updated); await saveAnswers(updated); setSavedThisApp((n) => n + items.length);
    const ids = new Set(items.map((i) => i.fieldId));
    const added = (mapFields(fields.filter((f) => ids.has(f.id)), profile, updated, countryCtx).candidates as AutofillCandidate[]).filter((c) => c.source === "answer");
    const addedIds = new Set(added.map((c) => c.fieldId));
    setSkipped((s) => s.filter((x) => !addedIds.has(x.fieldId)));
    setCandidates((c) => [...c.filter((x) => !addedIds.has(x.fieldId)), ...added]);
    let filled = 0;
    if (fill) {
      for (const item of items) {
        try {
          const result = await send({ type: "RJF_FILL_ACTIVE_TAB", fields: [{ fieldId: item.fieldId, value: added.find((c) => c.fieldId === item.fieldId)?.value ?? item.answer }], final: false });
          const outcome = (Array.isArray(result.results) ? result.results[0] : undefined) as { ok?: boolean; reason?: string } | undefined;
          if (outcome?.ok) { filled += 1; setProgress((p) => ({ ...p, [item.fieldId]: "ok" })); update(item.fieldId, { selected: false }); }
          else setFailures((f) => ({ ...f, [item.fieldId]: outcome?.reason ?? "Could not fill." }));
        } catch (error) { setFailures((f) => ({ ...f, [item.fieldId]: error instanceof Error ? error.message : "Could not fill." })); }
      }
      if (filled) { setFilledCount((n) => n + filled); try { await send({ type: "RJF_FINISH_FILL_ACTIVE_TAB" }); } catch { /* page changed */ } }
    }
    const n = items.length;
    setNotice(`Saved ${n} answer${n === 1 ? "" : "s"}${fill ? `; filled ${filled} on the page` : ""}. Similar questions will be suggested next time.`);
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

  // ---------- journey actions ----------
  /** #12: the user says they sent it. Logged as submitted with method "manual"; never presses anything on the page. */
  function sentMyself() {
    const job = pageJob ?? journey.job;
    const url = watchUrl || job?.url || "";
    if (url) {
      updateApplications((list) => submitManually(list, { url, title: job?.title ?? "", company: job?.company ?? "", resumeVersionId: resume?.id, resumeName: resume?.name, filledCount: totalFilled(journey) }));
    }
    setWatch("sent");
    dispatch({ type: "submitted", method: "manual" });
    pageStatus({ hide: true });
    void send({ type: "RJF_JUMP_CHIP_CLEAR_ACTIVE_TAB" }).catch(() => undefined);
  }

  async function goToReview(cell: QuestionCell, remaining: number) {
    chipOn.current = true;
    await goTo(cell.fieldId);
    const message = jumpChipMessage({ current: cell, remaining, queue: [] });
    if (message) void send({ ...message, remaining }).catch(() => undefined); // older background: focus alone still works
  }

  function stopReview() {
    dispatch({ type: "review_resolved", how: "stop" });
    chipOn.current = false;
    void send({ type: "RJF_JUMP_CHIP_CLEAR_ACTIVE_TAB" }).catch(() => undefined);
  }

  function openApplications() {
    setDetailsOpen(true);
    window.requestAnimationFrame(() => {
      const el = document.getElementById("rjf-applications") as HTMLDetailsElement | null;
      if (!el) return;
      el.open = true;
      el.scrollIntoView({ block: "start", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    });
  }

  function editRecap(item: RecapItem) {
    if (item.answerQuestion) { setDetailsOpen(true); setEditQuestion((e) => ({ question: item.answerQuestion!, n: (e?.n ?? 0) + 1 })); return; }
    onOpenHome?.("resume"); // profile facts are edited in the Resume workspace
  }

  function nextJob() {
    dispatch({ type: "reset" });
    setWatch("idle"); setFinished(false); setFilledLog([]); setProgress({}); setFilledCount(0); setAttachOutcome(undefined);
    setFields([]); setCandidates([]); setSkipped([]); setFileFields([]); setPageJob(undefined); setSavedThisApp(0);
    setNotice("Open the next job post or application form.");
  }

  function chooseTailoring() {
    dispatch({ type: "tailor_decided", decision, choice: "tailor" });
    if (pageJob && onUseJob) onUseJob({ title: pageJob.title, description: pageJob.description });
    onOpenHome?.("tailor");
  }

  function onPrimary(id: PrimaryActionId) {
    switch (id) {
      case "scan": void scan(true); break;
      case "read_job": void readJob(); break;
      case "continue": dispatch({ type: "tailor_decided", decision, choice: "skip" }); break;
      case "tailor": chooseTailoring(); break;
      case "open_form": void openOnPage().then((r) => {
        if (r.ok) { setNotice(`Pressed “${r.clicked ?? "Apply"}” to open the application.`); void extensionRuntime()?.sendMessage({ type: "RJF_DETECT_ACTIVE_TAB" }).catch(() => undefined); }
        else setNotice(r.reason ?? "Press Apply on the page yourself.");
      }); break;
      case "fill": void fillSelected(); break;
      case "stop": stopRef.current = true; break;
      case "go_to_field": if (review.current) void goToReview(review.current, review.remaining); break;
      case "sent_myself": sentMyself(); break;
      case "next_job": nextJob(); break;
    }
  }

  const statusLine = journey.stage === "fill" ? gridSummary(journey.cells, journey.elapsedMs)
    : journey.stage === "read" && fields.length ? `${fields.length} questions read · ${selected.length} ready to fill${skipped.length ? ` · ${skipped.length} for you` : ""}`
    : journey.stage === "open" && journey.formCount === 0 ? "Press Apply on the post, or let me open it."
    : undefined;
  const fallbackFile = attachOutcome && !attachOutcome.ok && attachOutcome.manual && resume ? resume.file : undefined;
  const reducedMotion = typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const stats = journey.stage === "submitted"
    ? completionStats({ filled: totalFilled(journey), saved: savedThisApp, resumeName: resume?.name, applications, currentUrl: journey.job?.url ?? watchUrl, method: journey.submitted?.method })
    : undefined;

  return (
    <section className="autofill-panel jr-screen" aria-label="Application">
      <StepIndicator stage={journey.stage} />
      {stale && (
        <div className="autofill-stale" role="alert">
          <span>Rezume Job Filler was updated, but Chrome is still running the old version in the background. Reload it, reopen this panel, then refresh the job page.</span>
          <button type="button" className="autofill-button" onClick={() => (globalThis as typeof globalThis & { chrome?: { runtime?: { reload?(): void } } }).chrome?.runtime?.reload?.()}>Reload extension</button>
        </div>
      )}
      <JourneyJobCard job={journey.job} fit={fit} resumeName={resume?.name} countryLine={journey.job ? countryLine(country) : undefined} />
      {journey.job && fit && fit.matched.length + fit.missing.length > 0 && (
        <p className="rjf-keywords-row">
          <button type="button" className="autofill-button autofill-button--quiet autofill-button--small" aria-pressed={keywordsShown} onClick={() => void toggleKeywords()}>
            {keywordsShown ? "Hide keywords on the page" : "Show job keywords on the page"}
          </button>
          {keywordNote && <span className="rjf-keywords-note"> {keywordNote}</span>}
        </p>
      )}
      {journey.stage !== "submitted" && (
        <StatusCard state={journey} readyToFill={selected.length} busy={busy} line={statusLine} hidePrimary={journey.stage === "review" && Boolean(review.current)} onAction={onPrimary}>
          {(journey.stage === "fit" || journey.stage === "tailor") && fit && (
            <TailorGateCard decision={decision} onTailor={chooseTailoring} onSkip={() => dispatch({ type: "tailor_decided", decision, choice: "skip" })} />
          )}
          <QuestionGrid cells={journey.cells} elapsedMs={journey.elapsedMs} />
          {journey.stage === "review" && (
            <ReviewQueueCard cells={journey.cells} skipped={journey.skipped} onGoTo={(cell, remaining) => void goToReview(cell, remaining)}
              onSkip={(cell) => dispatch({ type: "review_resolved", fieldId: cell.fieldId, how: "skipped" })} onStop={stopReview} />
          )}
          {fallbackFile && <ResumeFallback file={fallbackFile} onDownload={() => saveCopy(fallbackFile)} />}
          {watch === "watching" && journey.stage !== "your_move" && <SentMyselfBar onSent={sentMyself} onStop={() => { setWatch("idle"); pageStatus({ hide: true }); }} />}
        </StatusCard>
      )}
      {stats && (
        <CompletionCard stats={stats} recap={answerRecap(filledLog)} resumeFile={resume?.file} celebrate={shouldCelebrate(reducedMotion, journey.submitted?.method)}
          onDownload={resume ? () => saveCopy(resume.file) : undefined} onEditAnswer={editRecap} onOpenApplications={openApplications} onNext={nextJob} />
      )}

      {learned && (
        <p className="rjf-learned-note" role="status">
          {learnedNoteText(learned.note)}{" "}
          <button type="button" className="autofill-button autofill-button--quiet autofill-button--small" onClick={() => void undoLearned()}>Undo</button>
          {learned.note.host && <button type="button" className="autofill-button autofill-button--quiet autofill-button--small" onClick={() => void undoLearned(true)}>Undo and don't learn on {learned.note.host}</button>}
        </p>
      )}
      <details className="jr-details" open={detailsOpen} onToggle={(e) => setDetailsOpen(e.currentTarget.open)}>
      <summary>Answers, résumé and settings</summary>
      <div className="autofill-panel__header">
        <div>
          <p className="autofill-eyebrow">Application assistant</p>
          <h2 id="autofill-heading">Review &amp; fill</h2>
          <p className="autofill-intro">{autopilotMode === "autopilot"
            ? "Uses your saved profile and answers. Autopilot submits only when every check passes; anything it shouldn't answer is left to you."
            : "Uses your saved profile and answers. You review everything; the application is never submitted for you."}</p>
        </div>
      </div>

      <AutopilotPanel answers={answers} onAnswersChange={(next) => { setAnswers(next); void saveAnswers(next); }} onMode={setAutopilotMode} />

      <ApplicationsSummary list={applications}
        onRemove={(id) => updateApplications((list) => removeApplication(list, id))}
        onOutcome={(id, outcome) => updateApplications((list) => setOutcome(list, id, outcome))}
        onNotes={(id, notes) => updateApplications((list) => setNotes(list, id, notes))} />

      <JobCard job={pageJob} fit={fit} busy={busy} onRead={() => void readJob()}
        onUseForTailoring={pageJob && onUseJob ? () => { onUseJob({ title: pageJob.title, description: pageJob.description }); setNotice("Job sent to the Tailor tab and the résumé chooser."); } : undefined} />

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
      {aiNote && fields.length > 0 && (
        <p className="autofill-reason" role="status" aria-live="polite">
          {aiNote.text}{" "}
          {aiNote.state === "unavailable" && <button type="button" className="autofill-button autofill-button--small" disabled={busy} onClick={() => void runAi(fields, candidates, skipped)}>Retry AI</button>}
        </p>
      )}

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

      {fields.length > 0 && <NewQuestions questions={newQuestions} disabled={busy} onSave={saveNew} onGoTo={(id) => void goTo(id)} onDraft={settings.useAi ? draftFor : undefined} />}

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

      {finished && filledLog.length > 0 && (
        <details className="autofill-filled" open>
          <summary>Filled for you <span>{filledLog.length}</span></summary>
          <ul>
            {filledLog.map((entry) => (
              <li key={entry.fieldId}>
                <div>
                  <strong>{entry.label}</strong>
                  <small>{entry.value.slice(0, 80)}{entry.value.length > 80 ? "…" : ""}{entry.page > 1 ? ` · page ${entry.page}` : ""}</small>
                </div>
                <span className={`autofill-source is-${entry.source}`} title={entry.reason}>{SOURCE_LABEL[entry.source]}</span>
              </li>
            ))}
          </ul>
          <div className="autofill-actions">
            <button type="button" className="autofill-button autofill-button--quiet" onClick={() => void checkChanges()} disabled={busy}>Check my changes</button>
          </div>
          {edits && edits.length > 0 && (
            <ul className="autofill-edits" aria-label="Fields you changed">
              {edits.map((edit) => {
                const sensitive = isSensitiveQuestion(edit.question);
                return (
                  <li key={edit.fieldId}>
                    <div>
                      <strong>{edit.label}</strong>
                      <small>{edit.kind === "cleared" ? "You cleared this." : `You changed it to “${edit.current.slice(0, 80)}”.`}{edit.source ? ` Filled from: ${SOURCE_LABEL[edit.source]}.` : ""}</small>
                      {edit.done && <small role="status">{edit.done}</small>}
                    </div>
                    {!edit.done && (
                      <span className="autofill-edits__actions">
                        <button type="button" className="autofill-link" onClick={() => markEditWrong(edit)}>Mark wrong</button>
                        <button type="button" className="autofill-link" disabled={sensitive || edit.kind === "cleared" || !edit.current.trim()}
                          title={sensitive ? "Sensitive questions are never saved." : edit.kind === "cleared" ? "Nothing to save: the field is empty." : undefined}
                          onClick={() => saveEdit(edit)}>Save my answer for next time</button>
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </details>
      )}

      <section className="autofill-resume" aria-labelledby="autofill-resume-heading">
        <h3 id="autofill-resume-heading">Resume to attach</h3>
        <ResumeChooser profile={profile} jobDescription={jobDescription || pageJob?.description || ""} selectedId={resume?.id}
          onSelect={(version) => { setResume(version); setAttachOutcome(undefined); }} />
        <ResumeAttach
          scanned={fields.length > 0 || fileFields.length > 0} fileFields={fileFields} target={fileTarget} resume={resume}
          busy={busy || attaching} attaching={attaching} outcome={attachOutcome}
          onTarget={(id) => { setFileTarget(id); setAttachOutcome(undefined); }}
          onAttach={() => void attachSelected()} onGoTo={(id) => void goTo(id)} />
      </section>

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

      <SavedAnswersManager answers={answers} focus={editQuestion} onChange={(next) => { setAnswers(next); void saveAnswers(next); }} />

      <details className="autofill-settings">
        <summary>Autofill settings</summary>
        <label><input type="checkbox" checked={settings.autoDetect} onChange={(e) => void changeSettings({ autoDetect: e.currentTarget.checked })} /> Spot application forms automatically (checked on this device; shows a badge on the icon)</label>
        <label><input type="checkbox" checked={settings.autoOpenApply} disabled={!settings.autoDetect} onChange={(e) => void changeSettings({ autoOpenApply: e.currentTarget.checked })} /> Open the application automatically: on a job posting, press its Apply button and scan the form that opens (once per posting). Never presses one-click apply, “Apply with LinkedIn”-style buttons, or anything that sends the form.</label>
        <label><input type="checkbox" checked={settings.autoContinue} onChange={(e) => void changeSettings({ autoContinue: e.currentTarget.checked })} /> Continue to the next page automatically: after every field on a page is filled and checked, press its Next / Continue button (up to {MAX_PAGES} pages). Never presses Submit, Apply, Send or Finish.</label>
        <label><input type="checkbox" checked={settings.useAi} onChange={(e) => void changeSettings({ useAi: e.currentTarget.checked })} /> Use AI: match questions the rules can’t place (sends question text only) and offer “Draft with AI” on open questions (sends only profile facts related to that question and the Tailor job description — never your name, email, phone, address or links)</label>
      </details>

      <ul className="autofill-safety">
        <li>Passwords, IDs, payment, demographic, legal and consent questions are never filled or saved.</li>
        <li>Existing values are left alone unless you choose to replace them.</li>
        {autopilotMode === "autopilot"
          ? <li>Only Autopilot presses Submit, and only after its checks pass (answers, résumé, no CAPTCHA, your limits). Scan and Fill never press Submit.</li>
          : <li>You submit the application yourself. Submit, Send and Finish buttons, and any Apply button on a form you’re filling, are never pressed.</li>}
      </ul>
      </details>
    </section>
  );
}

interface ResumeAttachProps {
  scanned: boolean; fileFields: FileFieldDescriptor[]; target: string; resume?: ResumeVersion; busy: boolean; attaching: boolean;
  outcome?: AttachOutcome; onTarget(id: string): void; onAttach(): void; onGoTo(id: string): void;
}

function ResumeAttach({ scanned, fileFields, target, resume, busy, attaching, outcome, onTarget, onAttach, onGoTo }: ResumeAttachProps) {
  const field = fileFields.find((f) => f.id === target);
  if (!scanned) return <p className="autofill-reason">Scan the page to find its résumé upload field.</p>;
  return (
    <>
      {fileFields.length === 0
        ? <p className="autofill-reason">No file upload field was found on this page. If the site asks for your résumé on a later step, scan again there.</p>
        : (
          <fieldset className="autofill-resume__targets">
            <legend>Upload field on this page</legend>
            {fileFields.map((f) => (
              <label key={f.id} className="autofill-resume__target">
                <input type="radio" name="autofill-file-target" checked={target === f.id} onChange={() => onTarget(f.id)} disabled={busy} />
                <span>
                  <strong>{f.label}</strong>
                  {f.looksLikeResume && <em className="is-resume">Résumé / CV</em>}
                  {f.required && <em>Required</em>}
                  <small>{f.accept ? `Accepts ${f.accept}` : "Any file type"}{f.currentFiles.length ? ` · now holds ${f.currentFiles.join(", ")}` : ""}</small>
                </span>
              </label>
            ))}
          </fieldset>
        )}
      {field && field.currentFiles.length > 0 && !outcome?.ok && <p className="autofill-reason">This field already holds a file; attaching replaces it (Undo puts it back).</p>}
      {fileFields.length > 0 && (
        <div className="autofill-actions">
          <button type="button" className="autofill-button autofill-button--primary" onClick={onAttach} disabled={busy || !resume || !field}>
            {attaching ? "Attaching…" : resume ? `Attach ${resume.file.fileName}` : "Choose a résumé above"}
          </button>
          {field && <button type="button" className="autofill-link" onClick={() => onGoTo(field.id)}>Go to field</button>}
        </div>
      )}
      {outcome && (
        <div className={`autofill-resume__result ${outcome.ok ? "is-ok" : "is-failed"}`} role="status" aria-live="polite">
          {outcome.ok
            ? <p><strong>Attached {outcome.attachedName ?? outcome.fileName}</strong> to “{outcome.fieldLabel}”. {outcome.reason ?? "The page shows the file."} Check it before you submit.</p>
            : <p><strong>Couldn’t attach {outcome.fileName}.</strong> {outcome.reason}</p>}
          {!outcome.ok && outcome.manual && resume && (
            <p className="autofill-resume__manual">
              Attach it yourself: use the page’s upload button and pick <strong>{resume.file.fileName}</strong>.{" "}
              <button type="button" className="autofill-link" onClick={() => saveCopy(resume.file)}>{resumeDownload(resume.file).label}</button>{" · "}
              <button type="button" className="autofill-link" onClick={() => onGoTo(outcome.fieldId)}>Go to field</button>
            </p>
          )}
        </div>
      )}
    </>
  );
}

function SavedAnswersManager({ answers, focus, onChange }: { answers: SavedAnswer[]; focus?: { question: string; n: number }; onChange: (next: SavedAnswer[]) => void }) {
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState("");
  const [open, setOpen] = useState(false);
  // "Edit" on the completion card (#13): open this list at that saved answer.
  useEffect(() => {
    if (!focus) return;
    setOpen(true);
    const target = answers.find((a) => a.question === focus.question);
    if (!target) return;
    window.requestAnimationFrame(() => {
      const el = document.getElementById(`saved-answer-${target.id}`);
      el?.scrollIntoView({ block: "center" });
      el?.focus({ preventScroll: true });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus?.n]);
  return (
    <details className="autofill-saved" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Saved answers <span>{answers.length}</span></summary>
      <p className="autofill-reason">Reused for similar questions on any application. Stored only in this browser.</p>
      <ul>
        {answers.map((a) => (
          <li key={a.id}>
            <label>{a.question}
              <textarea id={`saved-answer-${a.id}`} rows={2} value={a.answer} onChange={(e) => onChange(answers.map((x) => (x.id === a.id ? { ...x, answer: e.currentTarget.value, updatedAt: new Date().toISOString() } : x)))} />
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
