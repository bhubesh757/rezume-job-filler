// Side panel state (Zustand). Pure reducers are exported for unit tests; the store talks to the background through an
// injected `send`, so tests run it against a fake.
import { create, type StoreApi, type UseBoundStore } from "zustand";
import { textToPdf } from "../core/pdf";
import type { CoverLetterResult, TailorResult } from "../core/ApiClient";
import type { AnswerQuestion, AnswersResponse, DetectResponse, GeneratedAnswer, HealthState, MapResponse, PanelRequest, Reply, ReviewState, Settings } from "../shared/messages";
import type { Application, CandidateProfile, FieldDescriptor, FieldKey, FileSpec, FillResult, Mapping, MappingValue, StepResult, SubmitResult } from "../shared/types";
import { isSensitiveKey } from "../shared/types";

export type Screen = "job" | "fill" | "review" | "tracker" | "settings";
export type RowStatus = "ok" | "review" | "missing";
export interface Row { field: FieldDescriptor; mapping: Mapping; status: RowStatus }
export type Send = (req: PanelRequest) => Promise<Reply<unknown>>;

export const isEmpty = (v: MappingValue): boolean => v === null || v === "" || (Array.isArray(v) && v.length === 0);

/** A user's edit is their explicit answer: source explicit, full confidence, no review needed. */
export function applyEdit(mappings: Mapping[], fieldId: string, value: MappingValue): Mapping[] {
  return mappings.map((m) => (m.field_id === fieldId
    ? { ...m, value: isEmpty(value) ? null : value, source: isEmpty(value) ? "none" : "explicit", confidence: isEmpty(value) ? 0 : 1, needs_review: isEmpty(value), reason: isEmpty(value) ? "cleared by you" : "edited by you" }
    : m));
}

export function rowsOf(fields: FieldDescriptor[], mappings: Mapping[]): Row[] {
  const byId = new Map(mappings.map((m) => [m.field_id, m]));
  return fields.map((field) => {
    const mapping = byId.get(field.field_id) ?? { field_id: field.field_id, key: "unknown", value: null, source: "none", confidence: 0, needs_review: true, reason: "not mapped" };
    const fileReady = field.html_type === "file" && mapping.key === "resume_file";
    const status: RowStatus = field.required && isEmpty(mapping.value) && !fileReady ? "missing" : mapping.needs_review ? "review" : "ok";
    return { field, mapping, status };
  });
}

/** Keys whose answer is prose the backend may draft (how_did_you_hear is a choice, so it is not drafted). */
export const ANSWER_KEYS: ReadonlySet<FieldKey> = new Set<FieldKey>(["why_company", "why_role", "about_you", "additional_info"]);

/** Empty, not-yet-answered free-text questions: the named keys in a text box or textarea, and unknown textareas. */
export function answerQuestions(fields: FieldDescriptor[], mappings: Mapping[]): AnswerQuestion[] {
  const byId = new Map(mappings.map((m) => [m.field_id, m]));
  const out: AnswerQuestion[] = [];
  for (const f of fields) {
    const m = byId.get(f.field_id);
    const key: FieldKey = m?.key ?? "unknown";
    if (isSensitiveKey(key) || m?.source === "explicit" || (m && !isEmpty(m.value))) continue;
    const prose = (ANSWER_KEYS.has(key) && (f.html_type === "textarea" || f.html_type === "text")) || (key === "unknown" && f.html_type === "textarea");
    if (prose) out.push({ field_id: f.field_id, label: f.label || f.name || f.field_id, maxlength: f.maxlength, key });
  }
  return out;
}

/** Drafted answers go in as AI values that always need your review; rows you answered or that have a value are kept. */
export function applyAnswers(mappings: Mapping[], fields: FieldDescriptor[], answers: GeneratedAnswer[]): Mapping[] {
  const asked = new Map(answerQuestions(fields, mappings).map((q) => [q.field_id, q]));
  const byField = new Map(answers.map((a) => [a.field_id, a]));
  const draft = (base: Mapping, q: AnswerQuestion, a: GeneratedAnswer): Mapping => {
    const text = a.text.trim();
    if (!text) return { ...base, value: null, source: "none", confidence: 0, needs_review: true, reason: "no answer drafted from your profile: write it yourself" };
    const cut = q.maxlength ? text.slice(0, q.maxlength) : text;
    const from = a.grounding.length ? ` (from your ${a.grounding.slice(0, 3).join(", ")})` : "";
    return { ...base, value: cut, source: "llm", confidence: Math.max(0, Math.min(1, a.confidence)), needs_review: true, reason: `AI draft${from}: read and edit it before you approve` };
  };
  const out = mappings.map((m) => {
    const q = asked.get(m.field_id); const a = byField.get(m.field_id);
    return q && a ? draft(m, q, a) : m;
  });
  for (const [id, q] of asked) {
    const a = byField.get(id);
    if (a && !mappings.some((m) => m.field_id === id)) out.push(draft({ field_id: id, key: q.key, value: null, source: "none", confidence: 0, needs_review: true, reason: "" }, q, a));
  }
  return out;
}

export const missingRequired = (rows: Row[]): Row[] => rows.filter((r) => r.status === "missing");

export interface ApproveGate { allowed: boolean; reasons: string[] }
export function approveGate(rows: Row[], review: ReviewState | null, duplicateConfirmed: boolean, killSwitch: boolean): ApproveGate {
  const reasons: string[] = [];
  const missing = missingRequired(rows).length;
  if (missing) reasons.push(`${missing} required field(s) are empty`);
  if (!review) reasons.push("review the page first");
  else {
    if (review.captcha) reasons.push("a CAPTCHA is on the page: complete it yourself");
    const errors = review.validation.issues.filter((i) => i.severity === "error").length;
    if (errors) reasons.push(`${errors} validation issue(s) on the page`);
    if (review.duplicate && !duplicateConfirmed) reasons.push("you already applied to this job: confirm the duplicate warning");
  }
  if (killSwitch) reasons.push("kill switch is on");
  return { allowed: reasons.length === 0, reasons };
}

export interface AppState {
  screen: Screen;
  busy: string | null;
  error: string | null;
  notice: string | null;
  health: HealthState | null;
  detect: DetectResponse | null;
  fields: FieldDescriptor[];
  mappings: Mapping[];
  mode: MapResponse["mode"] | null;
  fillResult: FillResult | null;
  review: ReviewState | null;
  duplicateConfirmed: boolean;
  submitResult: (SubmitResult & { duplicate?: boolean }) | null;
  applications: Application[];
  settings: Settings | null;
  profile: CandidateProfile | null;
  tailored: TailorResult | null;
  coverLetter: CoverLetterResult | null;
  tailorResume(): Promise<void>;
  draftCoverLetter(): Promise<void>;
  autoApply(): Promise<void>;
  autoApplying: boolean;
  jobResume: FileSpec | null;
  jobCover: FileSpec | null;
  attachCover(text: string): void;
  resumeName: string | null;
  loadResumeName(): Promise<void>;
  cancelTailor(): void;
  applyWithResume(text: string): Promise<void>;
  stopRequested: boolean;
  stopAutoApply(): void;
  undoFill(): Promise<void>;
  deleteAccount(): Promise<void>;
  forgetAnswers(): Promise<void>;
  setScreen(s: Screen): void;
  refreshHealth(): Promise<void>;
  detectJob(): Promise<void>;
  mapFields(): Promise<void>;
  draftAnswers(): Promise<void>;
  editValue(fieldId: string, value: MappingValue): void;
  fill(): Promise<void>;
  nextStep(): Promise<void>;
  loadReview(): Promise<void>;
  confirmDuplicate(): void;
  approveAndSubmit(): Promise<void>;
  loadApplications(): Promise<void>;
  loadSettings(): Promise<void>;
  saveSettings(patch: Partial<Settings>): Promise<void>;
  login(email: string, password: string): Promise<void>;
  logout(): Promise<void>;
  importProfile(json: string): Promise<void>;
  setResume(file: FileSpec | null): Promise<void>;
}

export type AppStore = UseBoundStore<StoreApi<AppState>>;

const pdfFile = (name: string, text: string): FileSpec => ({ name, type: "application/pdf", base64: btoa(textToPdf(text)) });

export function createAppStore(send: Send): AppStore {
  let tailorRun = 0;
  return create<AppState>()((set, get) => {
    async function call<T>(label: string, req: PanelRequest): Promise<T | undefined> {
      set({ busy: label, error: null });
      try {
        const reply = await send(req);
        if (!reply || !reply.ok) { set({ error: reply ? reply.error : "No answer from the extension." }); return undefined; }
        return reply.data as T;
      } catch (e) {
        set({ error: e instanceof Error ? e.message : String(e) });
        return undefined;
      } finally {
        set({ busy: null });
      }
    }
    return {
      screen: "job", busy: null, error: null, notice: null, health: null, detect: null, fields: [], mappings: [], mode: null,
      fillResult: null, review: null, duplicateConfirmed: false, submitResult: null, applications: [], settings: null, profile: null,
      tailored: null, coverLetter: null,
      tailorResume: async () => {
        const jobId = get().detect?.jobId;
        if (!jobId) return;
        const run = ++tailorRun;
        const r = await call<TailorResult>("Tailoring your resume", { type: "tailor", jobId });
        if (r && run === tailorRun) set({ tailored: r });
      },
      draftCoverLetter: async () => {
        const jobId = get().detect?.jobId;
        if (!jobId) return;
        const r = await call<CoverLetterResult>("Drafting a cover letter", { type: "coverLetter", jobId });
        if (r) set({ coverLetter: r });
      },
      // Fills and walks the pages of one application. It never submits: that stays your Approve click. It stops on
      // anything you have to see: an empty required field, a drafted answer, an error, or the last page.
      autoApplying: false,
      jobResume: null,
      jobCover: null,
      attachCover: (text) => set({ jobCover: pdfFile("cover-letter.pdf", text), notice: "Cover letter will be attached where the form asks for one." }),
      resumeName: null,
      // Asked quietly: a missing answer just leaves the row empty.
      loadResumeName: async () => {
        const r = await send({ type: "resume.name" });
        if (r.ok) set({ resumeName: (r.data as string | null) ?? null });
      },
      cancelTailor: () => { tailorRun++; set({ busy: null }); },
      // The tailored PDF is used for this job only; your saved resume is left as it is.
      applyWithResume: async (text) => {
        set({ jobResume: pdfFile("resume.pdf", text) });
        if (get().detect?.detect.isApplicationForm) await get().autoApply();
        else set({ notice: "Tailored PDF ready. Open the application form, then press Auto apply." });
      },
      stopRequested: false,
      stopAutoApply: () => set({ stopRequested: true }),
      undoFill: async () => {
        const n = await call<number>("Undoing", { type: "undo" });
        if (n !== undefined && n !== null) set({ fillResult: null, notice: `Put back ${n} field(s). Check custom dropdowns yourself.` });
      },
      deleteAccount: async () => {
        const s = await call<Settings>("Deleting your data", { type: "account.delete" });
        if (s) set({ settings: s, profile: null, notice: "Your account and stored data were deleted." });
      },
      autoApply: async () => {
        set({ autoApplying: true, stopRequested: false });
        const halted = () => { if (!get().stopRequested) return false; set({ notice: "Auto apply stopped by you." }); return true; };
        try {
        const stop = (screen: Screen, notice: string) => set({ screen, notice });
        let previous = "";
        for (let page = 0; page < 10; page++) {
          set({ notice: `Auto apply: working on page ${page + 1}. It will not submit.` });
          await get().mapFields();
          if (get().error || halted()) return;
          const seen = get().fields.map((f) => f.field_id).join("|");
          if (seen === previous) break;
          previous = seen;
          await get().fill();
          if (get().error || halted()) return;
          const rows = rowsOf(get().fields, get().mappings);
          const missing = missingRequired(rows).length;
          if (missing) return stop("fill", `Auto apply stopped: ${missing} required field(s) need you.`);
          if (rows.some((r) => r.mapping.source === "llm")) return stop("fill", "Auto apply stopped: read the drafted answer(s), then run it again.");
          const next = await call<StepResult>("Going to the next step", { type: "next" });
          if (!next) return;
          if (!next.moved) break;
        }
        set({ screen: "review" });
        await get().loadReview();
        set({ notice: "Filled. Check every value, then Approve & submit." });
        } finally { set({ autoApplying: false }); }
      },
      forgetAnswers: async () => { if (await call<boolean>("Forgetting", { type: "learned.clear" })) set({ notice: "Learned answers removed." }); },
      setScreen: (screen) => set({ screen, error: null, notice: null }),
      refreshHealth: async () => { const h = await call<HealthState>("Checking backend", { type: "health" }); if (h) set({ health: h }); },
      detectJob: async () => {
        const d = await call<DetectResponse>("Reading the page", { type: "detect" });
        if (d) set({ detect: d, review: null, submitResult: null, duplicateConfirmed: false, tailored: null, coverLetter: null, jobResume: null, jobCover: null });
      },
      mapFields: async () => {
        const m = await call<MapResponse>("Mapping fields", { type: "map" });
        if (!m) return;
        set({ fields: m.fields, mappings: m.mappings, mode: m.mode, fillResult: null, review: null, duplicateConfirmed: false });
        if (m.mode === "backend") await get().draftAnswers();
      },
      draftAnswers: async () => {
        const s = get();
        if (s.mode !== "backend") return;   // offline: free text stays empty + needs_review
        const questions = answerQuestions(s.fields, s.mappings);
        if (!questions.length) return;
        const r = await call<AnswersResponse>("Drafting answers", { type: "answers", jobId: s.detect?.jobId ?? null, questions });
        if (!r || r.offline) return;
        const drafted = r.answers.filter((a) => a.text.trim()).length;
        set({ mappings: applyAnswers(get().mappings, get().fields, r.answers), review: null, notice: `Drafted ${drafted} answer(s) from your profile: read and edit them before you approve.` });
      },
      editValue: (fieldId, value) => set({ mappings: applyEdit(get().mappings, fieldId, value), review: null }),
      fill: async () => {
        const r = await call<FillResult>("Filling the form", { type: "fill", mappings: get().mappings, ...(get().jobResume ? { resume: get().jobResume! } : {}), ...(get().jobCover ? { cover: get().jobCover! } : {}) });
        if (r) set({ fillResult: r, review: null, notice: `Filled ${r.filled.length} field(s); ${r.skipped.length} left for you.` });
      },
      nextStep: async () => {
        const r = await call<StepResult>("Going to the next step", { type: "next" });
        if (r) { set({ notice: r.moved ? `Moved to step ${r.step + 1}.` : "No Next button on this step." }); if (r.moved) await get().mapFields(); }
      },
      loadReview: async () => { const r = await call<ReviewState>("Checking the page", { type: "review" }); if (r) set({ review: r }); },
      confirmDuplicate: () => set({ duplicateConfirmed: true }),
      approveAndSubmit: async () => {
        const s = get();
        const gate = approveGate(rowsOf(s.fields, s.mappings), s.review, s.duplicateConfirmed, Boolean(s.settings?.killSwitch));
        if (!gate.allowed) { set({ error: gate.reasons.join("; ") }); return; }
        const job = s.detect?.detect.job;
        const r = await call<SubmitResult & { duplicate?: boolean }>("Submitting after your approval", {
          type: "approveAndSubmit", overrideDuplicate: s.duplicateConfirmed,
          job: { url: job?.url ?? "", title: job?.title ?? "", company: job?.company ?? "", platform: s.detect?.detect.platform ?? "generic" },
        });
        if (!r) return;
        set({ submitResult: r, review: r.duplicate ? { ...(s.review as ReviewState), duplicate: true } : null, duplicateConfirmed: false });
      },
      loadApplications: async () => { const a = await call<Application[]>("Loading applications", { type: "applications" }); if (a) set({ applications: a }); },
      loadSettings: async () => {
        const st = await call<Settings>("Loading settings", { type: "settings.get" });
        if (st) set({ settings: st });
        const p = await call<CandidateProfile | null>("Loading profile", { type: "profile.get" });
        if (p !== undefined) set({ profile: p });
      },
      saveSettings: async (patch) => { const st = await call<Settings>("Saving settings", { type: "settings.set", settings: patch }); if (st) set({ settings: st, notice: "Settings saved." }); },
      login: async (email, password) => { const st = await call<Settings>("Signing in", { type: "auth.login", email, password }); if (st) set({ settings: st, notice: `Signed in as ${email}.` }); },
      logout: async () => { const st = await call<Settings>("Signing out", { type: "auth.logout" }); if (st) set({ settings: st, notice: "Signed out." }); },
      importProfile: async (json) => {
        let parsed: CandidateProfile;
        try { parsed = JSON.parse(json) as CandidateProfile; } catch { set({ error: "That is not valid JSON." }); return; }
        const p = await call<CandidateProfile>("Importing profile", { type: "profile.import", profile: parsed });
        if (p) set({ profile: p, notice: "Profile imported." });
      },
      setResume: async (file) => { const ok = await call<boolean>("Saving resume", { type: "resume.set", file }); if (ok) set({ notice: file ? `Resume ${file.name} saved.` : "Resume removed." }); },
    };
  });
}

export const chromeSend: Send = (req) => chrome.runtime.sendMessage(req);
