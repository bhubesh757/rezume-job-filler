// Journey state machine for the side panel (#15). Pure: the panel dispatches events, renders the state.
// Stages only move forward (see JOURNEY_ORDER), except: `reset`, a different job, or a new form page (back to "read").
import { JOURNEY_ORDER, type BadgeSource, type JourneyStage, type QuestionCell, type QuestionState, type TailorDecision } from "./contracts";
import { applyProgress, FILLED_STATES, findCell, latestElapsed } from "./questionGrid";
import { reviewView } from "./reviewFlow";
import type { FitLike } from "./tailorGate";

export interface JourneyJob { title: string; company: string; url: string; description?: string; location?: string }
export type SubmitMethod = "site" | "manual" | "autopilot";

export interface JourneyState {
  stage: JourneyStage;
  job?: JourneyJob;
  fit?: FitLike;
  tailor?: TailorDecision;
  tailorChoice?: "tailor" | "skip";
  /** Questions the page reported (RJF_FORM_DETECTED count). */
  formCount: number;
  /** Form page number, 1-based once questions were read. */
  page: number;
  cells: QuestionCell[];
  /** ms the current fill has taken (from progress events or fill_done). */
  elapsedMs: number;
  /** Answers filled on earlier pages of this application. */
  filledBefore: number;
  /** Review items the user skipped (field ids). */
  skipped: string[];
  reviewStopped: boolean;
  submitted?: { method: SubmitMethod; at: string };
}

export type JourneyEvent =
  | { type: "job_detected"; job: JourneyJob }
  | { type: "fit_ready"; fit: FitLike }
  | { type: "tailor_decided"; decision: TailorDecision; choice?: "tailor" | "skip" }
  | { type: "form_open"; count: number }
  | { type: "questions_read"; cells: QuestionCell[] }
  | { type: "fill_progress"; fieldId: string; question: string; state: QuestionState; source?: BadgeSource; elapsedMs?: number }
  | { type: "fill_done"; elapsedMs?: number }
  | { type: "review_resolved"; fieldId?: string; how: "answered" | "skipped" | "stop" }
  | { type: "your_move" }
  | { type: "submitted"; method: SubmitMethod; at?: string }
  | { type: "reset" };

export const INITIAL_JOURNEY: JourneyState = Object.freeze({
  stage: "idle", formCount: 0, page: 0, cells: [], elapsedMs: 0, filledBefore: 0, skipped: [], reviewStopped: false,
}) as JourneyState;

/** Position in JOURNEY_ORDER; "idle" is -1. */
export const rank = (stage: JourneyStage) => JOURNEY_ORDER.indexOf(stage);
const atLeast = (stage: JourneyStage, target: JourneyStage): JourneyStage => (rank(stage) >= rank(target) ? stage : target);

/** Same posting regardless of query string / fragment (mirrors tracker.postingKey, kept here so this file stays import-light). */
export function jobKey(url: string): string {
  try { const u = new URL(url); return `${u.hostname}${u.pathname}`.replace(/\/+$/, "").toLowerCase(); } catch { return url.trim().toLowerCase(); }
}

const filledCount = (cells: QuestionCell[]) => cells.filter((c) => FILLED_STATES.includes(c.state)).length;

/** After the fill ends or a review item settles: review if anything is left, else it's the user's move. */
function afterFill(state: JourneyState): JourneyState {
  const left = reviewView(state.cells, state.skipped).remaining;
  return { ...state, stage: left > 0 && !state.reviewStopped ? "review" : "your_move" };
}

export function journeyReducer(state: JourneyState, event: JourneyEvent): JourneyState {
  switch (event.type) {
    case "reset":
      return INITIAL_JOURNEY;

    case "job_detected": {
      const job = event.job;
      if (!job || (!job.url && !job.title)) return state;
      const differentJob = state.job && job.url && state.job.url && jobKey(job.url) !== jobKey(state.job.url);
      if (differentJob) return { ...INITIAL_JOURNEY, job, stage: "detected" };
      const merged: JourneyJob = { ...state.job, ...job, title: job.title || state.job?.title || "", company: job.company || state.job?.company || "", url: job.url || state.job?.url || "" };
      return { ...state, job: merged, stage: atLeast(state.stage, "detected") };
    }

    case "fit_ready": {
      const next = { ...state, fit: event.fit };
      return state.job && rank(state.stage) < rank("fit") ? { ...next, stage: "fit" } : next;
    }

    case "tailor_decided": {
      const next: JourneyState = { ...state, tailor: event.decision, ...(event.choice ? { tailorChoice: event.choice } : {}) };
      if (state.stage === "idle" || rank(state.stage) > rank("tailor")) return next;
      const wantsTailoring = event.decision.tailor && event.choice !== "skip";
      if (wantsTailoring) return { ...next, stage: "tailor" };
      return { ...next, stage: state.formCount > 0 ? "read" : "open" };
    }

    case "form_open": {
      const count = Math.max(0, Math.floor(Number.isFinite(event.count) ? event.count : 0));
      const next = { ...state, formCount: count };
      if (state.stage === "submitted") return next;
      if (count > 0) return rank(state.stage) < rank("read") ? { ...next, stage: "read" } : next;
      return state.job && rank(state.stage) < rank("open") ? { ...next, stage: "open" } : next;
    }

    case "questions_read": {
      if (state.stage === "submitted") return state;
      const cells = event.cells;
      const samePage = state.cells.length > 0 && cells.every((c) => findCell(state.cells, c.fieldId) >= 0);
      const pastFill = rank(state.stage) >= rank("fill");
      if (pastFill && !samePage) {
        // A new page of the same application: keep the running total, start the new page fresh.
        return { ...state, stage: "read", cells, page: state.page + 1, filledBefore: state.filledBefore + filledCount(state.cells), skipped: [], reviewStopped: false, elapsedMs: 0 };
      }
      return { ...state, stage: pastFill ? "read" : atLeast(state.stage, "read"), cells, page: Math.max(1, state.page), skipped: samePage ? state.skipped : [], reviewStopped: false };
    }

    case "fill_progress": {
      if (state.stage === "submitted" || !event.fieldId) return state;
      const cells = applyProgress(state.cells, event);
      const elapsedMs = event.elapsedMs === undefined ? state.elapsedMs : latestElapsed(state.elapsedMs, { elapsedMs: event.elapsedMs });
      const next = { ...state, cells, elapsedMs, page: Math.max(1, state.page) };
      if (state.stage === "review") return afterFill(next);
      if (state.stage === "your_move") return next;
      return { ...next, stage: "fill" };
    }

    case "fill_done": {
      if (state.stage === "idle" || state.stage === "submitted") return state;
      if (rank(state.stage) > rank("fill")) return state;
      // A field still "filling" never reported back: ask the user to check it. A required one left empty is theirs.
      const cells = state.cells.map((c) => (c.state === "filling" ? { ...c, state: "check" as const }
        : c.state === "empty" && c.required ? { ...c, state: "required" as const } : c));
      const elapsedMs = event.elapsedMs !== undefined && Number.isFinite(event.elapsedMs) ? Math.max(state.elapsedMs, event.elapsedMs) : state.elapsedMs;
      return afterFill({ ...state, cells, elapsedMs });
    }

    case "review_resolved": {
      if (!["fill", "review", "your_move"].includes(state.stage)) return state;
      if (event.how === "stop") return { ...state, reviewStopped: true, stage: state.stage === "fill" ? "fill" : "your_move" };
      if (!event.fieldId) return state;
      let next = state;
      if (event.how === "answered") {
        const i = findCell(state.cells, event.fieldId);
        if (i < 0) return state;
        next = { ...state, cells: state.cells.map((c, j) => (j === i ? { ...c, state: "done" as const, source: "user" as const } : c)) };
      } else {
        if (state.skipped.includes(event.fieldId)) return state;
        next = { ...state, skipped: [...state.skipped, event.fieldId] };
      }
      return state.stage === "review" ? afterFill(next) : next;
    }

    case "your_move":
      if (state.stage === "idle" || state.stage === "submitted") return state;
      return { ...state, stage: "your_move" };

    case "submitted":
      if (state.stage === "submitted") return state;
      if (state.stage === "idle" && !state.job) return state;
      return { ...state, stage: "submitted", submitted: { method: event.method, at: event.at ?? new Date().toISOString() } };

    default:
      return state;
  }
}

// ---------- step indicator (#14) and status copy ----------

/** 1-based step number ("idle" is 0). */
export function stepNumber(stage: JourneyStage): number { return rank(stage) + 1; }
export const STEP_TOTAL = JOURNEY_ORDER.length;
export function stepCounter(stage: JourneyStage): string { return stage === "idle" ? "No application yet" : `Step ${stepNumber(stage)} of ${STEP_TOTAL}`; }
/** 0..1 for the progress bar. */
export function stageProgress(stage: JourneyStage): number { return stepNumber(stage) / STEP_TOTAL; }

/** Short plain-verb status copy per stage. Our own wording. */
export const STAGE_COPY: Record<JourneyStage, { title: string; detail: string }> = {
  idle: { title: "No job on this tab", detail: "Open a job post or an application form and I’ll pick it up." },
  detected: { title: "Job spotted", detail: "Reading the post to see what it asks for." },
  fit: { title: "Skills matched", detail: "Here’s how your résumé lines up with this job." },
  tailor: { title: "Pick your résumé", detail: "Tailor a copy for this job, or send the one you have." },
  open: { title: "Opening the form", detail: "Waiting for the application form to show up." },
  read: { title: "Reading questions", detail: "Matching each question to your profile and saved answers." },
  fill: { title: "Filling answers", detail: "Writing answers in and checking each one sticks." },
  review: { title: "Check a few answers", detail: "One at a time. I’ll take you to each field." },
  your_move: { title: "Your move", detail: "Look it over and submit it on the site. I never press Submit for you." },
  submitted: { title: "Sent", detail: "It’s logged in your applications." },
};

export type PrimaryActionId = "scan" | "read_job" | "continue" | "tailor" | "open_form" | "fill" | "stop" | "go_to_field" | "sent_myself" | "next_job";

/** The single next action the journey screen offers. */
export function primaryAction(state: JourneyState, ctx: { readyToFill?: number; busy?: boolean } = {}): { id: PrimaryActionId; label: string } {
  switch (state.stage) {
    case "idle": return { id: "scan", label: "Check this page" };
    case "detected": return { id: "read_job", label: "Read the job" };
    case "fit": return state.tailor?.tailor ? { id: "tailor", label: "Tailor a copy" } : { id: "continue", label: "Continue" };
    case "tailor": return { id: "continue", label: "Continue to the form" };
    case "open": return state.formCount > 0 ? { id: "scan", label: "Read the questions" } : { id: "open_form", label: "Open the application" };
    case "read": {
      const n = ctx.readyToFill ?? 0;
      return n > 0 ? { id: "fill", label: `Fill ${n} answer${n === 1 ? "" : "s"}` } : { id: "scan", label: "Read the questions" };
    }
    case "fill": return { id: "stop", label: "Stop" };
    case "review": return { id: "go_to_field", label: "Go to field" };
    case "your_move": return { id: "sent_myself", label: "I sent it myself" };
    case "submitted": return { id: "next_job", label: "Start the next one" };
    default: return { id: "scan", label: "Check this page" };
  }
}

/** Answers filled across every page of this application so far. */
export function totalFilled(state: JourneyState): number { return state.filledBefore + filledCount(state.cells); }
