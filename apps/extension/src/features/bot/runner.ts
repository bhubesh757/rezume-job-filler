// Autopilot run controller (background service worker). One run per tab, driven by tab events and form detection,
// persisted so it survives a service-worker restart and works with the side panel closed.
// Everything chrome-specific is injected (BotDeps), so the state machine is unit-tested with fakes.
//
// Loop per page: moment → (open | pause | read → map → fill → verify → attach → advance | gate → submit → confirm).
// It never types secrets, never solves CAPTCHAs, never creates accounts, and presses Submit only when submitGate()
// allows it, with a fresh per-run gate token.
import type { ResumeProfile } from "@rezume/contracts";
import { repeaterEntries, type RepeaterEntry, type SavedAnswer } from "../autofill/chrome-api";
import type { ContinueResult, OpenApplicationResult } from "../autofill/contracts";
import type { AttachResumeResult, FileFieldDescriptor, ResumeVersion, StoredResumeFile } from "../library/types";
import { markSubmitted, postingKey, upsertApplication, type ApplicationRecord } from "../application/tracker";
import {
  hostMatches, PAUSE_TEXT, submitGate,
  type AutopilotRun, type AutopilotSettings, type GateInput, type MomentResult, type PauseReason, type RunState,
  type SubmitRequest, type SubmitResult,
} from "./contracts";
import type { BotField } from "./classify";
import { pageSignature, planPage, type PagePlan, type PlanItem } from "./plan";
import { AUTOPILOT_LIVE_KEY, asRuns, dayStart, EVENTS_CAP, normalizeSettings, upsertHistory } from "./store";
import { AUTOPILOT_RUNS_KEY } from "./contracts";

// ---------- injected dependencies ----------

export interface StorageArea { get(key: string): Promise<Record<string, unknown>>; set(items: Record<string, unknown>): Promise<void> }

/** Thrown by the page port when Chrome has not given the extension access to the tab's site. */
export class NoAccessError extends Error {}

export interface ScanResult { fields: BotField[]; fileFields: FileFieldDescriptor[]; pageTitle?: string }
export interface JobInfo { title?: string; company?: string; url?: string; description?: string }
export interface FillOutcome { fieldId: string; ok: boolean; reason?: string }
export type RepeaterSection = "experience" | "education" | "websites";
export interface EntryResult { index: number; ok: boolean; action: "filled" | "kept" | "added" | "skipped"; filled: string[]; failed: Array<{ question: string; reason: string }>; reason?: string }
export interface EntriesResult { ok: boolean; added: number; results: EntryResult[]; reason?: string }

/** Page actions on one tab (the background routes them to the page engine; tests fake them). */
export interface PagePort {
  tab(tabId: number): Promise<{ url: string; title?: string; active?: boolean } | undefined>;
  moment(tabId: number, extra?: { gateToken?: string }): Promise<MomentResult | undefined>;
  /** `reveal` scrolls the whole page first so lazily shown questions are read (first read of a page only). */
  scan(tabId: number, reveal?: boolean): Promise<ScanResult | undefined>;
  fill(tabId: number, items: Array<{ fieldId: string; value: string; key?: string; eeoDecline?: boolean }>): Promise<FillOutcome[]>;
  /** Fills a repeating section (Work Experience / Education / Websites) in the frame that holds it. */
  fillEntries(tabId: number, section: RepeaterSection, entries: RepeaterEntry[]): Promise<EntriesResult>;
  finish(tabId: number): Promise<void>;
  attach(tabId: number, fieldId: string, file: Pick<StoredResumeFile, "fileName" | "mimeType" | "dataBase64">): Promise<AttachResumeResult>;
  continuePage(tabId: number): Promise<ContinueResult>;
  openApplication(tabId: number): Promise<OpenApplicationResult>;
  submit(tabId: number, request: SubmitRequest): Promise<SubmitResult>;
  jobInfo(tabId: number): Promise<JobInfo | undefined>;
  status(tabId: number, payload: Record<string, unknown>): Promise<void>;
}

export interface BotData {
  settings(): Promise<AutopilotSettings>;
  /** Autofill settings that still apply: form detection, auto-open, and whether AI may be used at all. */
  autofill(): Promise<{ autoDetect: boolean; autoOpenApply: boolean; useAi: boolean }>;
  profile(): Promise<ResumeProfile | undefined>;
  answers(): Promise<SavedAnswer[]>;
  resume(): Promise<ResumeVersion | undefined>;
  applications(): Promise<ApplicationRecord[]>;
  saveApplications(list: ApplicationRecord[]): Promise<void>;
}

export interface BotAi {
  /** A grounded answer for one open question, or undefined. Only called when the user allowed AI drafts. */
  answer(field: BotField, profile: ResumeProfile, jobText: string): Promise<string | undefined>;
}

export interface Notice { tabId: number; runId: string; title: string; message: string }

export interface BotDeps {
  page: PagePort;
  data: BotData;
  session: StorageArea;
  local: StorageArea;
  now(): number;
  id(): string;
  sleep(ms: number): Promise<void>;
  notify(notice: Notice): void;
  broadcast(run: AutopilotRun): void;
  ai?: BotAi;
  /** Poll a paused page for changes (sign-in done, challenge solved). Default on; tests turn it off. */
  watchPaused?: boolean;
  /** Scale for waits (tests use 0). */
  timeScale?: number;
}

// ---------- persisted per-tab state ----------

interface Live {
  run: AutopilotRun;
  gateToken?: string;
  /** Apply presses on this run (a posting is opened at most twice). */
  opened: number;
  /** Submit retries after a validation error. */
  submitRetries: number;
  /** Signature of the page the run paused on, to notice that it changed. */
  pausedAt?: { moment: string; sig: string; url: string; step: string };
  manual: boolean;
}

const WORKING: RunState[] = ["detecting", "opening", "reading", "mapping", "filling", "verifying", "advancing", "ready_to_submit", "submitting", "confirming"];
const TERMINAL: RunState[] = ["done", "failed", "stopped"];
/** Pauses that end by themselves when anything on the page changes (signed in, code entered, challenge solved). */
const WATCH_ANY: PauseReason[] = ["sign_in", "create_account", "verification", "captcha", "unknown_page"];
/**
 * Pauses where the person is answering on the page: only a new page (URL, kind of page or wizard step) carries on,
 * so Autopilot never refills a field while they edit it. Otherwise they press Resume.
 */
const WATCH_PAGE: PauseReason[] = ["assist_mode", "required_unanswered", "sensitive_unanswered", "consent_needed", "upload_failed", "validation_error", "max_steps"];
type Snapshot = { moment: string; sig: string; url: string; step: string };
const NO_ACCESS = "Chrome hasn't given Rezume Job Filler access to this site. Open the side panel here and press Scan (choose Allow), then Resume.";

type Outcome = "next" | "halt";

export class AutopilotController {
  private lives = new Map<number, Live>();
  private driving = new Set<number>();
  private kicks = new Set<number>();
  private starting = new Set<number>();
  private watching = new Set<number>();
  private stops = new Set<number>();
  private loaded: Promise<void>;

  constructor(private deps: BotDeps) {
    this.loaded = this.load();
  }

  // ---------- public API (messages and tab events) ----------

  /** After a service-worker restart: continue runs that were working; paused runs wait for their page to change. */
  async restore(): Promise<void> {
    await this.loaded;
    for (const [tabId, live] of this.lives) {
      if (WORKING.includes(live.run.state)) { this.event(live, "reading", "Picked up again after the extension restarted."); await this.persist(live); void this.drive(tabId); }
      else if (live.run.state === "paused") this.watch(tabId);
    }
  }

  /** Resolves once no run is being driven or started (tests; also handy before reading final state). */
  async whenIdle(): Promise<void> {
    await this.loaded;
    for (let i = 0; i < 10_000 && (this.driving.size || this.starting.size); i += 1) await new Promise((r) => setTimeout(r, 0));
  }

  async status(tabId: number): Promise<AutopilotRun | undefined> {
    await this.loaded;
    return this.lives.get(tabId)?.run;
  }

  /** Starts (or resumes) a run on a tab. `manual` = the person asked (panel button), not automatic detection. */
  async start(tabId: number, manual = true): Promise<{ ok: boolean; run?: AutopilotRun; error?: string }> {
    await this.loaded;
    const existing = this.lives.get(tabId);
    if (existing) { if (existing.run.state === "paused") await this.resume(tabId); return { ok: true, run: existing.run }; }
    const settings = normalizeSettings(await this.deps.data.settings());
    if (settings.mode === "off") return { ok: false, error: "Autopilot is off. Choose Assist or Autopilot in its settings first." };
    if (this.starting.has(tabId)) return { ok: true };
    this.starting.add(tabId);
    try {
      const tab = await this.deps.page.tab(tabId);
      if (!tab?.url) return { ok: false, error: "That tab is not available." };
      const live = this.create(tabId, tab.url, tab.title ?? "", manual);
      await this.persist(live);
      void this.drive(tabId);
      return { ok: true, run: live.run };
    } finally { this.starting.delete(tabId); }
  }

  async stop(tabId: number, note = "Stopped by you."): Promise<AutopilotRun | undefined> {
    await this.loaded;
    const live = this.lives.get(tabId);
    if (!live) return undefined;
    this.stops.add(tabId);
    live.run.pause = { reason: "user_stopped", detail: note };
    this.event(live, "stopped", note);
    await this.finishRun(tabId, live);
    void this.deps.page.status(tabId, { hide: true }).catch(() => undefined);
    return live.run;
  }

  async resume(tabId: number): Promise<AutopilotRun | undefined> {
    await this.loaded;
    const live = this.lives.get(tabId);
    if (!live) return undefined;
    if (live.run.state === "paused") {
      live.run.pause = undefined;
      live.submitRetries = 0;
      this.event(live, "reading", "Resumed.");
      await this.persist(live);
    }
    void this.drive(tabId);
    return live.run;
  }

  /** A page finished loading (or a single-page app changed its URL) in a tab. */
  async onPageLoaded(tabId: number, url?: string): Promise<void> {
    await this.loaded;
    const live = this.lives.get(tabId);
    if (live) {
      if (live.run.state === "paused") {
        // A run left paused for over an hour is abandoned once the person browses on.
        if (this.deps.now() - Date.parse(live.run.updatedAt) > 60 * 60_000) { await this.stop(tabId, "Left paused for over an hour; closed."); return; }
        if (live.run.pause?.reason === "duplicate" || live.run.pause?.reason === "blocked_host") {
          // Nothing to resume here; once the tab moves on to another posting, this run is closed so a new one can start.
          if (url && postingKey(url) !== live.run.postingKey && postingKey(url) !== postingKey(live.run.url)) await this.stop(tabId, "Moved on to another page.");
          return;
        }
        await this.resume(tabId);
      } else void this.drive(tabId);
    }
  }

  /** The background's local check saw a job posting with an Apply control (no form yet). */
  async onPostingDetected(tabId: number, url: string): Promise<void> {
    await this.loaded;
    if (!this.lives.has(tabId)) await this.maybeAutoStart(tabId, url, false);
  }

  /** The background's local form check found (count > 0) or did not find an application form. */
  async onFormDetected(tabId: number, url: string, count: number): Promise<void> {
    await this.loaded;
    if (count > 0 && !this.lives.has(tabId)) await this.maybeAutoStart(tabId, url, true);
  }

  async onTabRemoved(tabId: number): Promise<void> {
    await this.loaded;
    if (this.lives.has(tabId)) await this.stop(tabId, "The tab was closed.");
  }

  // ---------- run lifecycle ----------

  private create(tabId: number, url: string, title: string, manual: boolean): Live {
    const at = new Date(this.deps.now()).toISOString();
    const run: AutopilotRun = {
      id: this.deps.id(), tabId, postingKey: postingKey(url), url, title, company: "", ats: "generic",
      state: "detecting", step: 0, filled: 0, leftForYou: 0, startedAt: at, updatedAt: at, events: [{ at, state: "detecting", note: manual ? "Started by you." : "Application spotted." }],
    };
    const live: Live = { run, opened: 0, submitRetries: 0, manual };
    this.lives.set(tabId, live);
    this.stops.delete(tabId);
    this.deps.broadcast(run);
    return live;
  }

  private async maybeAutoStart(tabId: number, url: string | undefined, formFound: boolean) {
    if (this.starting.has(tabId) || this.lives.has(tabId)) return;
    const settings = normalizeSettings(await this.deps.data.settings());
    if (settings.mode === "off") return;
    const autofill = await this.deps.data.autofill();
    if (!autofill.autoDetect) return;
    let host = "";
    try { host = new URL(url ?? "").hostname; } catch { /* checked below */ }
    if (!host || hostMatches(host, settings.blockedHosts)) return; // blocked hosts: nothing automatic, not even a run
    if (!formFound) {
      if (!autofill.autoOpenApply) return;
      let moment: MomentResult | undefined;
      try { moment = await this.deps.page.moment(tabId); } catch { return; } // no access: stay silent
      const opens = moment && ((moment.moment === "posting" && moment.confidence === "high") || moment.moment === "chooser");
      if (!opens) return;
    }
    if (this.lives.has(tabId)) return;
    this.starting.add(tabId);
    try {
      const tab = await this.deps.page.tab(tabId);
      const live = this.create(tabId, tab?.url ?? url ?? "", tab?.title ?? "", false);
      await this.persist(live);
    } finally { this.starting.delete(tabId); }
    void this.drive(tabId);
  }

  /** Runs the loop for a tab; a second call while running only asks for one more pass. */
  private async drive(tabId: number): Promise<void> {
    // Callers have awaited `loaded`; the lock is taken synchronously so whenIdle() never misses a starting drive.
    if (this.driving.has(tabId)) { this.kicks.add(tabId); return; }
    this.driving.add(tabId);
    try {
      do {
        this.kicks.delete(tabId);
        const live = this.lives.get(tabId);
        if (!live || TERMINAL.includes(live.run.state)) break;
        if (live.run.state === "paused") {
          // A kick while paused (navigation, change) re-checks the page only when it really changed.
          if (!(await this.pageChanged(tabId, live))) break;
          live.run.pause = undefined;
          this.event(live, "reading", "The page changed; carrying on.");
          await this.persist(live);
        }
        try { await this.loop(tabId, live); }
        catch (error) {
          if (this.lives.get(tabId) !== live || TERMINAL.includes(live.run.state)) break;
          if (error instanceof NoAccessError) await this.pause(tabId, live, "unknown_page", NO_ACCESS);
          else await this.pause(tabId, live, "unknown_page", `Something went wrong: ${error instanceof Error ? error.message : "unknown error"}`.slice(0, 200));
        }
      } while (this.kicks.has(tabId));
    } finally { this.driving.delete(tabId); }
    const live = this.lives.get(tabId);
    if (live?.run.state === "paused") this.watch(tabId);
  }

  private halted(tabId: number, live: Live) { return this.stops.has(tabId) || this.lives.get(tabId) !== live || TERMINAL.includes(live.run.state); }

  private async loop(tabId: number, live: Live) {
    for (let guard = 0; guard < 80; guard += 1) {
      if (this.halted(tabId, live)) return;
      if ((await this.once(tabId, live)) === "halt") return;
    }
    await this.pause(tabId, live, "max_steps", "Too many actions on one application.");
  }

  /** One decision on the current page. */
  private async once(tabId: number, live: Live): Promise<Outcome> {
    const { page, data } = this.deps;
    const settings = normalizeSettings(await data.settings());
    if (settings.mode === "off") { await this.stop(tabId, "Autopilot was turned off."); return "halt"; }
    const tab = await page.tab(tabId);
    if (!tab?.url) { await this.stop(tabId, "The tab is gone."); return "halt"; }
    const host = hostOf(tab.url);
    if (hostMatches(host, settings.blockedHosts)) return this.pause(tabId, live, "blocked_host", host);

    const moment = await this.readMoment(tabId);
    if (!moment) return this.pause(tabId, live, "unknown_page", "The page did not answer.");
    live.run.ats = moment.ats !== "generic" ? moment.ats : live.run.ats;
    if (tab.url !== live.run.url && moment.moment !== "confirmation") live.run.url = tab.url;

    if (moment.moment === "confirmation") return this.confirmed(tabId, live, "The site confirmed the application.");
    if (await this.alreadyApplied(live, tab.url)) return this.pause(tabId, live, "duplicate", "posting already submitted");

    switch (moment.moment) {
      case "sign_in": case "create_account": case "verification": case "captcha":
        return this.pause(tabId, live, moment.moment, moment.signals.slice(0, 3).join(", "));
      case "closed":
        live.run.pause = undefined;
        this.event(live, "failed", "The posting is closed.");
        this.deps.notify({ tabId, runId: live.run.id, title: "Posting closed", message: `${live.run.title || host}: no longer accepting applications.` });
        await this.finishRun(tabId, live);
        return "halt";
      case "email_apply":
        this.event(live, "failed", "This job takes applications by email only.");
        this.deps.notify({ tabId, runId: live.run.id, title: "Apply by email", message: `${live.run.title || host} takes applications by email; Autopilot doesn't send email.` });
        await this.finishRun(tabId, live);
        return "halt";
      case "posting": case "chooser":
        return this.open(tabId, live, moment);
      case "form": case "review":
        return this.handleForm(tabId, live, moment, settings, host);
      default: {
        // Unknown page: a page with questions is still worth reading; otherwise wait for the person.
        const scan = await page.scan(tabId, true);
        if (scan && scan.fields.length >= 2) return this.handleForm(tabId, live, { ...moment, moment: "form" }, settings, host, scan);
        return this.pause(tabId, live, "unknown_page", moment.signals.slice(0, 3).join(", "));
      }
    }
  }

  private async readMoment(tabId: number): Promise<MomentResult | undefined> {
    for (let i = 0; i < 3; i += 1) {
      const m = await this.deps.page.moment(tabId);
      if (m) return m;
      await this.wait(1000);
    }
    return undefined;
  }

  private async open(tabId: number, live: Live, moment: MomentResult): Promise<Outcome> {
    const { page } = this.deps;
    if (!live.run.title || !live.run.company) {
      const job = await page.jobInfo(tabId).catch(() => undefined);
      if (job) { live.run.title = live.run.title || job.title || ""; live.run.company = job.company || live.run.company; if (job.url) live.run.postingKey = postingKey(job.url); }
      if (await this.alreadyApplied(live, live.run.url)) return this.pause(tabId, live, "duplicate", "posting already submitted");
    }
    if (live.opened >= 2) return this.pause(tabId, live, "unknown_page", "Pressed Apply, but no application form appeared.");
    this.event(live, "opening", moment.moment === "chooser" ? "Choosing how to apply." : "Opening the application.");
    await this.persist(live);
    const before = await this.snapshot(tabId);
    const result = await page.openApplication(tabId);
    if (!result.ok) {
      if (result.alreadyOpen) { live.opened += 1; return "next"; }
      return this.pause(tabId, live, "unknown_page", result.reason ?? "Could not find a single Apply button.");
    }
    live.opened += 1;
    this.event(live, "opening", `Pressed “${result.clicked ?? "Apply"}”.`);
    await this.persist(live);
    await this.waitForChange(tabId, before);
    return "next";
  }

  private async handleForm(tabId: number, live: Live, moment: MomentResult, settings: AutopilotSettings, host: string, firstScan?: ScanResult): Promise<Outcome> {
    const { page, data } = this.deps;
    if (live.run.step === 0) live.run.step = 1;
    this.event(live, "reading", `Reading page ${live.run.step}.`);
    await this.persist(live);
    void page.status(tabId, { text: `Autopilot: reading page ${live.run.step}…`, tone: "work", stoppable: true }).catch(() => undefined);
    const scan = firstScan ?? await page.scan(tabId, true);
    if (!scan) return this.pause(tabId, live, "unknown_page", "Could not read the questions on this page.");
    if (!live.run.title) live.run.title = scan.pageTitle ?? "";

    const profile = await data.profile();
    if (!profile) return this.pause(tabId, live, "required_unanswered", "Add your profile in the Resume tab first.");
    const answers = await data.answers();
    const ctx = { profile, answers, settings };

    // Map → fill → verify, then once more for questions that appeared because of an answer ("If yes, explain").
    this.event(live, "mapping", `${scan.fields.length} question(s) on this page.`);
    let plan = planPage(scan.fields, ctx);
    await this.aiFill(live, plan, profile, settings, tabId);
    let fields = scan.fields;
    let fileFields = scan.fileFields;
    let unverified = 0;
    const done = new Set<string>();
    for (let round = 0; round < 2; round += 1) {
      const todo = plan.fill.filter((i) => !done.has(i.fieldId));
      if (todo.length) {
        this.event(live, "filling", `Filling ${todo.length} field(s).`);
        await this.persist(live);
        void page.status(tabId, { text: `Autopilot: filling ${todo.length} field(s)…`, tone: "work", stoppable: true }).catch(() => undefined);
        const { ok, failedRequired } = await this.fillAndVerify(tabId, live, todo);
        ok.forEach((id) => done.add(id));
        unverified = failedRequired;
        if (this.halted(tabId, live)) return "halt";
      }
      const again = await page.scan(tabId, false);
      if (!again) break;
      fileFields = again.fileFields;
      const fresh = again.fields.filter((f) => !fields.some((g) => g.id === f.id));
      fields = again.fields;
      const recheck = planPage(fields, ctx);
      // Fields we filled whose value is gone get one more try in the next round.
      const lost = recheck.fill.filter((i) => done.has(i.fieldId));
      lost.forEach((i) => done.delete(i.fieldId));
      plan = recheck;
      if (round === 0) await this.aiFill(live, plan, profile, settings, tabId);
      if (!fresh.length && !lost.length) break;
    }
    // Repeating sections (Work Experience / Education / Websites) from the profile, after the single questions.
    const entriesLeft = moment.moment === "form" ? await this.fillRepeaters(tabId, live, profile) : 0;
    if (this.halted(tabId, live)) return "halt";
    try { await page.finish(tabId); } catch { /* page changed */ }

    // Résumé.
    const resumeField = fileFields.find((f) => f.looksLikeResume) ?? (fileFields.length === 1 && fileFields[0].required ? fileFields[0] : undefined);
    const resumeRequired = Boolean(resumeField?.required);
    let resumeAttached = Boolean(resumeField?.currentFiles.length);
    if (resumeField && !resumeAttached) {
      const version = await data.resume();
      if (version && version.status !== "draft" && version.status !== "archived") {
        this.event(live, "verifying", `Attaching ${version.file.fileName}.`);
        const result = await page.attach(tabId, resumeField.id, { fileName: version.file.fileName, mimeType: version.file.mimeType, dataBase64: version.file.dataBase64 }).catch(() => ({ ok: false, reason: "The page did not respond." } as AttachResumeResult));
        resumeAttached = result.ok;
        if (result.ok) live.run.filled += 1;
        else if (resumeRequired) return this.pause(tabId, live, "upload_failed", result.reason ?? "The site did not accept the file.");
      } else if (resumeRequired) return this.pause(tabId, live, "upload_failed", "No résumé is selected in your library.");
    }

    live.run.leftForYou = plan.sensitiveUnanswered.length + plan.consentsNeeded.length + plan.requiredUnanswered.length + entriesLeft;
    if (plan.sensitiveUnanswered.length) return this.pause(tabId, live, "sensitive_unanswered", `${plan.sensitiveUnanswered.length} question(s)`, plan.sensitiveUnanswered);
    if (plan.consentsNeeded.length) return this.pause(tabId, live, "consent_needed", `${plan.consentsNeeded.length} declaration(s)`, plan.consentsNeeded);
    if (plan.requiredUnanswered.length) return this.pause(tabId, live, "required_unanswered", `${plan.requiredUnanswered.length} question(s)`, plan.requiredUnanswered);

    if (unverified > 0) return this.pause(tabId, live, "validation_error", `${unverified} field(s) didn't keep their value`);
    const after = (await page.moment(tabId)) ?? moment;
    if (after.moment === "confirmation") return this.confirmed(tabId, live, "The site confirmed the application.");
    if (after.submitLabel && (after.moment === "form" || after.moment === "review")) {
      return this.gate(tabId, live, settings, host, after, plan, { unverified, resumeRequired, resumeAttached });
    }
    return this.advance(tabId, live, settings, after, unverified);
  }

  /** Fills each repeating section the page has; returns how many entry fields (or entries) were left for the person. */
  private async fillRepeaters(tabId: number, live: Live, profile: ResumeProfile): Promise<number> {
    const all = repeaterEntries(profile);
    let left = 0;
    for (const section of ["experience", "education", "websites"] as const) {
      const entries = all[section];
      if (!entries.length) continue;
      const r = await this.deps.page.fillEntries(tabId, section, entries).catch(() => undefined);
      if (!r || !r.results.length) continue; // no such section on this page
      const filled = r.results.reduce((n, x) => n + x.filled.length, 0);
      const failed = r.results.reduce((n, x) => n + x.failed.length, 0);
      const skipped = r.results.filter((x) => x.action === "skipped").length;
      live.run.filled += filled;
      left += failed + skipped;
      this.event(live, "filling", `${section}: ${filled} field(s) filled${r.added ? `, ${r.added} entr${r.added === 1 ? "y" : "ies"} added` : ""}${failed + skipped ? `, ${failed + skipped} left for you` : ""}.`);
    }
    await this.persist(live);
    return left;
  }

  /** Optional AI help for required open questions, only when the person allowed AI answers. */
  private async aiFill(live: Live, plan: PagePlan, profile: ResumeProfile, settings: AutopilotSettings, tabId: number) {
    const ai = this.deps.ai;
    if (!ai || !settings.allowAiDrafts || !plan.aiCandidates.length) return;
    if (!(await this.deps.data.autofill()).useAi) return;
    const job = await this.deps.page.jobInfo(tabId).catch(() => undefined);
    for (const field of plan.aiCandidates.slice(0, 6)) {
      let value: string | undefined;
      try { value = await ai.answer(field, profile, job?.description ?? ""); } catch { value = undefined; }
      if (!value?.trim()) continue;
      const q = (field.question || field.label).split(" · ")[0];
      plan.fill.push({ fieldId: field.id, value, source: "ai", label: q, required: field.required, qclass: "normal" } satisfies PlanItem);
      plan.requiredUnanswered = plan.requiredUnanswered.filter((x) => x !== q.replace(/\s*\*\s*$/, "").slice(0, 160));
    }
    plan.aiCandidates = [];
    if (plan.fill.some((i) => i.source === "ai")) this.event(live, "mapping", "AI answered some open questions (allowed in settings).");
  }

  /** Fills, then refills once whatever the page did not keep. Returns filled ids and required fields still failing. */
  private async fillAndVerify(tabId: number, live: Live, items: PlanItem[]) {
    const { page } = this.deps;
    const send = (list: PlanItem[]) => page.fill(tabId, list.map((i) => ({ fieldId: i.fieldId, value: i.value, ...(i.key ? { key: i.key } : {}), ...(i.eeoDecline ? { eeoDecline: true } : {}) }))).catch(() => [] as FillOutcome[]);
    const first = await send(items);
    const okIds = new Set(first.filter((r) => r.ok).map((r) => r.fieldId));
    let failed = items.filter((i) => !okIds.has(i.fieldId));
    this.event(live, "verifying", `Checked ${okIds.size} of ${items.length}.`);
    if (failed.length) {
      const second = await send(failed);
      second.filter((r) => r.ok).forEach((r) => okIds.add(r.fieldId));
      failed = items.filter((i) => !okIds.has(i.fieldId));
    }
    live.run.filled += okIds.size;
    await this.persist(live);
    return { ok: [...okIds], failedRequired: failed.filter((i) => i.required).length };
  }

  private async advance(tabId: number, live: Live, settings: AutopilotSettings, moment: MomentResult, unverified: number): Promise<Outcome> {
    if (unverified > 0) return this.pause(tabId, live, "validation_error", `${unverified} field(s) didn't keep their value`);
    if (live.run.step >= settings.maxSteps) return this.pause(tabId, live, "max_steps", `${live.run.step} pages`);
    this.event(live, "advancing", "Moving to the next page.");
    await this.persist(live);
    const before = await this.snapshot(tabId);
    const result = await this.deps.page.continuePage(tabId);
    if (!result.ok) {
      if (moment.errors.length) return this.pause(tabId, live, "validation_error", moment.errors[0]);
      return this.pause(tabId, live, "unknown_page", result.reason ?? "No single Next button on this page.");
    }
    const changed = await this.waitForChange(tabId, before);
    if (!changed) {
      const now = await this.deps.page.moment(tabId);
      return this.pause(tabId, live, now?.errors.length ? "validation_error" : "unknown_page", now?.errors[0] ?? `Pressed “${result.clicked ?? "Next"}”, but the page didn't change.`);
    }
    live.run.step += 1;
    this.event(live, "advancing", `Pressed “${result.clicked ?? "Next"}”; now on page ${live.run.step}.`);
    await this.persist(live);
    return "next";
  }

  private async gate(tabId: number, live: Live, settings: AutopilotSettings, host: string, moment: MomentResult, plan: PagePlan,
    page: { unverified: number; resumeRequired: boolean; resumeAttached: boolean }): Promise<Outcome> {
    this.event(live, "ready_to_submit", `Ready: “${moment.submitLabel}”.`);
    await this.persist(live);
    const stats = await this.submitStats();
    const input: GateInput = {
      settings, host, moment,
      requiredEmpty: plan.requiredUnanswered.length, sensitiveUnanswered: plan.sensitiveUnanswered.length, consentsNeeded: plan.consentsNeeded.length,
      unapprovedAiValues: 0, // AI answers are only used when settings.allowAiDrafts is on
      unverified: page.unverified, resumeRequired: page.resumeRequired, resumeAttached: page.resumeAttached,
      alreadyApplied: await this.alreadyApplied(live, live.run.url),
      submittedToday: stats.today, msSinceLastSubmit: stats.sinceLast,
    };
    const decision = submitGate(input);
    if (!decision.allow) {
      if (decision.reason === "too_soon") {
        const waitMs = settings.minGapSeconds * 1000 - stats.sinceLast;
        if (waitMs <= 5 * 60_000) {
          await this.pause(tabId, live, "too_soon", decision.detail);
          await this.wait(waitMs + 500, true);
          if (this.halted(tabId, live) || live.run.state !== "paused" || live.run.pause?.reason !== "too_soon") return "halt";
          live.run.pause = undefined;
          this.event(live, "reading", "Done waiting.");
          await this.persist(live);
          return "next";
        }
      }
      return this.pause(tabId, live, decision.reason, decision.detail);
    }
    return this.submit(tabId, live, moment);
  }

  private async submit(tabId: number, live: Live, moment: MomentResult): Promise<Outcome> {
    const { page } = this.deps;
    live.gateToken = this.deps.id();
    this.event(live, "submitting", `Pressing “${moment.submitLabel}”.`);
    await this.persist(live);
    void page.status(tabId, { text: "Autopilot: submitting…", tone: "work" }).catch(() => undefined);
    // Arm the page with this run's token, then ask it to press Submit (it re-checks everything itself).
    await page.moment(tabId, { gateToken: live.gateToken }).catch(() => undefined);
    const result = await page.submit(tabId, { type: "RJF_SUBMIT_PAGE", gateToken: live.gateToken, expectLabel: moment.submitLabel })
      .catch(() => ({ ok: false, outcome: "no_change", reason: "The page did not respond." } as SubmitResult));
    live.gateToken = undefined;
    // Counts toward the daily cap / gap only when the site took it (a rejected or no-op press does not).
    if (result.outcome === "confirmed" || result.outcome === "navigated_unconfirmed") live.run.submittedAt = live.run.submittedAt ?? new Date(this.deps.now()).toISOString();
    switch (result.outcome) {
      case "confirmed": return this.confirmed(tabId, live, `Pressed “${result.pressed ?? moment.submitLabel}”; the site confirmed it.`);
      case "step_advanced":
        live.run.step += 1;
        this.event(live, "advancing", `Pressed “${result.pressed ?? moment.submitLabel}”; there is another page.`);
        await this.persist(live);
        return "next";
      case "navigated_unconfirmed": {
        this.event(live, "confirming", "Submitted; waiting for the site's confirmation.");
        await this.persist(live);
        for (let i = 0; i < 8; i += 1) {
          await this.wait(1500);
          const m = await page.moment(tabId).catch(() => undefined);
          if (m?.moment === "confirmation") return this.confirmed(tabId, live, "The site confirmed the application.");
        }
        return this.pause(tabId, live, "unknown_page", "Submitted, but the site showed no confirmation. Check the page.");
      }
      case "validation_error":
        if (live.submitRetries < 1) { live.submitRetries += 1; this.event(live, "verifying", "The site rejected some answers; refilling once."); await this.persist(live); return "next"; }
        return this.pause(tabId, live, "validation_error", result.errors?.[0] ?? result.reason ?? "The site rejected some answers.");
      case "captcha": return this.pause(tabId, live, "captcha", "challenge shown after Submit");
      default: return this.pause(tabId, live, "unknown_page", result.reason ?? "Submit was not pressed.");
    }
  }

  private async confirmed(tabId: number, live: Live, note: string): Promise<Outcome> {
    if (!live.run.submittedAt && live.run.filled === 0 && live.run.step === 0) {
      // A confirmation page with nothing done in this run (e.g. reopened later): nothing to record.
      this.event(live, "stopped", "Nothing to do on this page.");
      await this.finishRun(tabId, live);
      return "halt";
    }
    const at = new Date(this.deps.now()).toISOString();
    live.run.confirmedAt = at;
    live.run.pause = undefined;
    this.event(live, "confirming", note);
    const list = await this.deps.data.applications();
    const resume = await this.deps.data.resume().catch(() => undefined);
    const url = live.run.url;
    let next = upsertApplication(list, { url, title: live.run.title, company: live.run.company, resumeVersionId: resume?.id, resumeName: resume?.name, filledCount: live.run.filled, leftForYou: 0 }, new Date(this.deps.now()));
    next = markSubmitted(next, url, new Date(this.deps.now()));
    await this.deps.data.saveApplications(next);
    this.event(live, "done", live.run.submittedAt ? "Application sent by Autopilot." : "Application sent.");
    this.deps.notify({ tabId, runId: live.run.id, title: "Application sent", message: `${live.run.title || "Application"}${live.run.company ? ` · ${live.run.company}` : ""}` });
    void this.deps.page.status(tabId, { text: "Application sent ✓", tone: "ok" }).catch(() => undefined);
    await this.finishRun(tabId, live);
    return "halt";
  }

  private async pause(tabId: number, live: Live, reason: PauseReason, detail: string, questions?: string[]): Promise<Outcome> {
    if (this.halted(tabId, live)) return "halt";
    const repeat = live.run.state === "paused" && live.run.pause?.reason === reason;
    live.run.pause = { reason, detail: detail.slice(0, 200), ...(questions?.length ? { questions: questions.slice(0, 12) } : {}) };
    this.event(live, "paused", `${reason}: ${detail}`.slice(0, 200));
    live.pausedAt = await this.snapshot(tabId);
    await this.persist(live);
    await this.archive(live.run);
    if (!repeat && reason !== "too_soon") {
      this.deps.notify({ tabId, runId: live.run.id, title: reason === "assist_mode" ? "Ready for you to submit" : "Autopilot needs you", message: `${live.run.title ? `${live.run.title}: ` : ""}${PAUSE_TEXT[reason]}` });
    }
    void this.deps.page.status(tabId, { text: reason === "assist_mode" ? "Filled. Review it, then submit it yourself" : "Autopilot paused: your turn", tone: "you" }).catch(() => undefined);
    return "halt";
  }

  // ---------- watching paused pages ----------

  private watch(tabId: number) {
    if (this.deps.watchPaused === false || this.watching.has(tabId)) return;
    const live = this.lives.get(tabId);
    const reason = live?.run.pause?.reason;
    if (!live || !reason || (!WATCH_ANY.includes(reason) && !WATCH_PAGE.includes(reason))) return;
    this.watching.add(tabId);
    void (async () => {
      try {
        const until = this.deps.now() + 20 * 60_000;
        while (this.deps.now() < until) {
          await this.wait(4000, true);
          const current = this.lives.get(tabId);
          if (current !== live || live.run.state !== "paused" || this.driving.has(tabId)) return;
          if (await this.pageChanged(tabId, live)) { void this.drive(tabId); return; }
        }
      } finally { this.watching.delete(tabId); }
    })();
  }

  private async snapshot(tabId: number): Promise<Snapshot> {
    const tab = await this.deps.page.tab(tabId).catch(() => undefined);
    const moment = await this.deps.page.moment(tabId).catch(() => undefined);
    const scan = moment && (moment.moment === "form" || moment.moment === "review" || moment.moment === "unknown") ? await this.deps.page.scan(tabId, false).catch(() => undefined) : undefined;
    return { moment: moment?.moment ?? "", sig: `${scan ? pageSignature(scan.fields) : ""}#${moment?.counts.requiredEmpty ?? ""}`, url: tab?.url ?? "", step: String(moment?.step?.index ?? "") };
  }

  private async pageChanged(tabId: number, live: Live): Promise<boolean> {
    const before = live.pausedAt;
    if (!before) return true;
    const now = await this.snapshot(tabId);
    if (now.url !== before.url || now.moment !== before.moment || now.step !== before.step) return true;
    const reason = live.run.pause?.reason;
    // On a form the person is editing, typing is not a reason to carry on (it would refill what they change).
    return Boolean(reason && WATCH_ANY.includes(reason)) && before.moment !== "form" && before.moment !== "review" && now.sig !== before.sig;
  }

  private async waitForChange(tabId: number, before: Snapshot): Promise<boolean> {
    for (let i = 0; i < 12; i += 1) {
      await this.wait(i === 0 ? 1200 : 1000);
      const now = await this.snapshot(tabId).catch(() => undefined);
      if (now && now.moment && (now.url !== before.url || now.moment !== before.moment || now.step !== before.step || now.sig !== before.sig)) return true;
    }
    return false;
  }

  // ---------- bookkeeping ----------

  private async alreadyApplied(live: Live, url: string): Promise<boolean> {
    if (live.run.confirmedAt) return false;
    const keys = new Set([live.run.postingKey, postingKey(url)]);
    const apps = await this.deps.data.applications();
    if (apps.some((a) => a.status === "submitted" && keys.has(postingKey(a.url)))) return true;
    const history = await this.history();
    return history.some((r) => r.id !== live.run.id && keys.has(r.postingKey) && Boolean(r.confirmedAt || r.submittedAt));
  }

  private async submitStats(): Promise<{ today: number; sinceLast: number }> {
    const now = this.deps.now();
    const runs = [...(await this.history()), ...[...this.lives.values()].map((l) => l.run)];
    const seen = new Set<string>();
    const times = runs.filter((r) => !seen.has(r.id) && seen.add(r.id) && r.submittedAt).map((r) => Date.parse(r.submittedAt!));
    const start = dayStart(now);
    const last = times.length ? Math.max(...times) : undefined;
    return { today: times.filter((t) => t >= start).length, sinceLast: last === undefined ? Infinity : now - last };
  }

  private event(live: Live, state: RunState, note: string) {
    const at = new Date(this.deps.now()).toISOString();
    live.run.state = state;
    live.run.updatedAt = at;
    live.run.events = [...live.run.events, { at, state, note }].slice(-EVENTS_CAP);
    this.deps.broadcast(live.run);
  }

  private async finishRun(tabId: number, live: Live) {
    if (this.lives.get(tabId) === live) this.lives.delete(tabId);
    await this.saveLive();
    await this.archive(live.run);
    this.deps.broadcast(live.run);
  }

  private async history(): Promise<AutopilotRun[]> {
    try { return asRuns((await this.deps.local.get(AUTOPILOT_RUNS_KEY))[AUTOPILOT_RUNS_KEY]); } catch { return []; }
  }

  private async archive(run: AutopilotRun) {
    try { await this.deps.local.set({ [AUTOPILOT_RUNS_KEY]: upsertHistory(await this.history(), run) }); } catch { /* history is a convenience */ }
  }

  private async persist(live: Live) {
    if (this.lives.get(live.run.tabId) !== live) return;
    await this.saveLive();
  }

  private async saveLive() {
    const record: Record<string, Live> = {};
    for (const [tabId, live] of this.lives) record[String(tabId)] = live;
    try { await this.deps.session.set({ [AUTOPILOT_LIVE_KEY]: record }); } catch { /* session storage unavailable: in-memory only */ }
  }

  private async load() {
    try {
      const raw = (await this.deps.session.get(AUTOPILOT_LIVE_KEY))[AUTOPILOT_LIVE_KEY] as Record<string, Live> | undefined;
      for (const [key, live] of Object.entries(raw ?? {})) {
        if (live?.run && typeof live.run.id === "string") this.lives.set(Number(key), { ...live, opened: live.opened ?? 0, submitRetries: live.submitRetries ?? 0, manual: live.manual === true });
      }
    } catch { /* nothing stored */ }
  }

  /** Waits; long waits are split so the service worker sees activity (`keepAlive`). */
  private async wait(ms: number, keepAlive = false) {
    const scaled = ms * (this.deps.timeScale ?? 1);
    if (!keepAlive || scaled <= 20_000) { await this.deps.sleep(scaled); return; }
    for (let left = scaled; left > 0; left -= 20_000) {
      await this.deps.sleep(Math.min(20_000, left));
      await this.deps.page.tab(-1).catch(() => undefined); // any extension API call keeps the worker alive
    }
  }
}

function hostOf(url: string): string {
  try { return new URL(url).hostname; } catch { return ""; }
}
