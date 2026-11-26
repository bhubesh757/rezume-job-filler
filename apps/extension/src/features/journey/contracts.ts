// v0.12 "journey" shared contract. Owned by the integrator: agents implement against it and do not change
// these shapes on their own branches (add new optional fields only, and say so in the commit message).
// Pure types + tiny pure helpers only: no chrome.*, no DOM, so content script, background and panel can import it.
//
// Product rules that still hold (README "Principles"): original UI and copy (Rezifi is a reference only),
// never invent facts, never fill sensitive/legal/consent fields without a standing consent, Submit only via the
// Autopilot submit gate.

import type { AnswerSource } from "../autofill/contracts";

// ---------- journey stages (side panel state machine, #15) ----------

export type JourneyStage =
  | "idle"        // no job or form on this tab
  | "detected"    // a posting or form was spotted
  | "fit"         // job read, skills matched
  | "tailor"      // tailoring (or deciding to skip it)
  | "open"        // waiting for / opening the application form
  | "read"        // reading the form's questions
  | "fill"        // filling
  | "review"      // one-at-a-time review queue
  | "your_move"   // user must press Next/Submit on the page
  | "submitted";  // site confirmed (or the user said they sent it)

export const JOURNEY_ORDER: JourneyStage[] = ["detected", "fit", "tailor", "open", "read", "fill", "review", "your_move", "submitted"];

// ---------- per-question state (question grid #6, review queue #8) ----------

export type QuestionState =
  | "empty"      // found, not filled yet
  | "filling"    // being written now
  | "filled"     // filled from profile / saved answer, verified
  | "ai"         // filled with an AI-suggested value: needs a look
  | "check"      // filled but low confidence / verify mismatch: needs a look
  | "required"   // required and we have no answer: user must answer
  | "file"       // a résumé / file upload
  | "done";      // user confirmed or answered it

export interface QuestionCell {
  fieldId: string;
  question: string;
  state: QuestionState;
  source?: BadgeSource;
  confidence?: number;
  required?: boolean;
}

/** States that go into the review queue, in this order of priority. */
export const NEEDS_REVIEW: QuestionState[] = ["required", "check", "ai"];

export function reviewQueue(cells: QuestionCell[]): QuestionCell[] {
  const rank = (s: QuestionState) => NEEDS_REVIEW.indexOf(s);
  return cells.filter((c) => rank(c.state) >= 0).sort((a, b) => rank(a.state) - rank(b.state));
}

// ---------- on-page badges (#7) ----------

/** Where a value came from. "user" = typed or confirmed by the user; "resume" = attached file. */
export type BadgeSource = AnswerSource | "user" | "resume";

export type MarkKind = "filled" | "needs" | "check" | "done" | "required";

/** RJF_MARK_FIELDS payload item. `kind` alone (no source) must keep working: v0.11 senders send only that. */
export interface FieldMark {
  fieldId: string;
  kind: MarkKind;
  source?: BadgeSource;
  confidence?: number;
}

/** Badge text. Our own wording; do not reuse Rezifi's labels. */
export function badgeText(mark: Pick<FieldMark, "kind" | "source">): string {
  if (mark.kind === "needs") return "Needs you";
  if (mark.kind === "required") return "Required · needs you";
  if (mark.kind === "check") return "Please check";
  if (mark.kind === "done") return "Confirmed";
  switch (mark.source) {
    case "profile": return "From your profile";
    case "answer": return "Your saved answer";
    case "ai": return "Suggested · check";
    case "user": return "Confirmed";
    case "resume": return "Résumé attached";
    default: return "Filled for you";
  }
}

// ---------- content-script messages added in v0.12 ----------

/** Panel/background → content: show a small "go to" chip pinned on the page for the next review item (#8). */
export interface JumpChipRequest { type: "RJF_JUMP_CHIP"; fieldId: string; label: string; remaining: number }
export interface JumpChipClear { type: "RJF_JUMP_CHIP_CLEAR" }

/** Panel → content (top frame): highlight job-description terms on the posting page (#2). Uses CSS Custom Highlight API. */
export interface KeywordHighlightRequest { type: "RJF_HIGHLIGHT_KEYWORDS"; matched: string[]; missing: string[] }
export interface KeywordHighlightClear { type: "RJF_CLEAR_KEYWORDS" }
export interface KeywordHighlightResult { ok: boolean; matchedHits: number; missingHits: number }

/** Content → runtime (broadcast) while filling: one event per field state change (#6). */
export interface FillProgressEvent {
  type: "RJF_FILL_PROGRESS";
  fieldId: string;
  question: string;
  state: QuestionState;
  source?: BadgeSource;
  /** ms since the fill started */
  elapsedMs: number;
}

/** Panel → content: values the USER typed into fields the extension did not fill or changed afterwards (#9). */
export interface UserValuesRequest { type: "RJF_USER_VALUES" }
export interface UserValue { fieldId: string; question: string; value: string; kind: "text" | "choice" }
export interface UserValuesResult { ok: boolean; values: UserValue[] }

// ---------- job understanding (#1) and tailor gate (#3) ----------

export interface JobSkill { name: string; required: boolean; aliases?: string[] }
export interface JobSkills { skills: JobSkill[]; source: "llm" | "local"; cachedAt: string }
/** API: POST /api/jobs/skills { text } → JobSkills (mock provider returns source "local"). */
export interface JobSkillsRequest { text: string; title?: string }

export const TAILOR_THRESHOLD = 0.6;
export type TailorDecision = { tailor: false; reason: "fits" | "no_description" } | { tailor: true; reason: "gaps"; missing: string[] };

// ---------- country answer sets (#4) ----------

export interface CountryAnswerSet {
  country: string;            // ISO 3166-1 alpha-2, e.g. "IN"
  phoneCode: string;          // "+91"
  answers: Record<string, string>; // meaningKey → answer (work authorisation, notice period, expected CTC…)
  updatedAt: string;
}
export const COUNTRY_SETS_KEY = "rezume.countrySets.v1";

// ---------- remote rules (#17) ----------

/** Versioned DATA (never code) fetched from GET /api/rules; validated before use; bundled copy is the fallback. */
export interface RulesBundle {
  schema: 1;
  version: string;            // e.g. "2026.11.26-1"
  issuedAt: string;
  atsHosts: Array<{ system: string; pattern: string }>;      // RegExp source strings
  atsMarkers: Array<{ system: string; selector: string }>;
  portals: Array<{ portal: string; hostPattern: string; title?: string; company?: string; location?: string; description?: string;
    /** Optional (v0.12 #21): RegExp source the URL path must match (e.g. Naukri "^/job-listings-"). */
    pathPattern?: string;
    /** Optional (v0.12 #21): selector for the salary text. */
    salary?: string }>;
  questionSynonyms: Record<string, string[]>;
  /** Optional (v0.12 #21): plain phrases that make a question sensitive (never filled). "=pan" means the whole question. Remote rules can only add to these. */
  sensitiveQuestions?: string[];
}
export const RULES_CACHE_KEY = "rezume.rules.v1";

// ---------- job portals (#21) ----------

export type JobPortal = "naukri" | "foundit" | "instahyre" | "linkedin" | "indeed" | "other";
export interface JobCapture {
  portal: JobPortal; url: string; title: string; company: string; location: string; description: string;
  /** Optional (v0.12 #21): salary text as the page shows it, e.g. "₹12–18 LPA" (never inferred). */
  salary?: string;
  /** Optional (v0.12 #21): where the fields came from. */
  via?: "portal" | "json-ld" | "page";
}
