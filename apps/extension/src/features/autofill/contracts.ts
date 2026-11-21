// Shared contracts for the v0.8 autofill workflow. Owned by the integrator: agents implement against
// these shapes and do not change them. Types only (plus constants), so any entry may import it without
// creating a shared runtime chunk (content.js must stay self-contained).

/** Extra autofill settings added in v0.8 (merged into AutofillSettings in answers.ts). */
export interface AutofillSettingsV08 {
  /**
   * Off by default. When on, after a page's fields are filled AND verified, the extension may press that
   * page's Next/Continue control. It never presses Submit, Apply, Send, Finish or an equivalent.
   */
  autoContinue: boolean;
}
export const DEFAULT_AUTO_CONTINUE = false;

// ---------- multi-page: Next/Continue ----------

/** Classification of a clickable control by its visible text / accessible name / value. */
export type NavKind = "next" | "submit" | "other";

/** Panel → background: "RJF_CONTINUE_ACTIVE_TAB"; background → top frame: "RJF_CONTINUE_PAGE". */
export interface ContinueRequest { type: "RJF_CONTINUE_PAGE" }
export interface ContinueResult {
  ok: boolean;
  /** Visible text of the control that was pressed (a "next" control only). */
  clicked?: string;
  /** Why nothing was pressed: no next control, ambiguous, only submit-like controls, unverified fields. */
  reason?: string;
}

// ---------- opening the application from a job posting (v0.9.1) ----------

/** Panel → background: "RJF_OPEN_APPLICATION_ACTIVE_TAB"; background → top frame: "RJF_OPEN_APPLICATION". */
export interface OpenApplicationRequest { type: "RJF_OPEN_APPLICATION" }
export interface OpenApplicationResult {
  ok: boolean;
  /** Visible text of the control that was pressed. */
  clicked?: string;
  /** True when the tab is navigating to another page (the form is scanned once it loads). */
  navigating?: boolean;
  /** True when the page already shows an application form, so nothing was pressed. */
  alreadyOpen?: boolean;
  reason?: string;
}

// ---------- learning from corrections ----------

/** Where a filled value came from; shown next to each filled field and saved answer. */
export type AnswerSource = "profile" | "answer" | "ai";

/** Panel → background: "RJF_USER_EDITS_ACTIVE_TAB"; background → frames: "RJF_USER_EDITS". */
export interface UserEditsRequest { type: "RJF_USER_EDITS" }
/** Fields the extension filled whose current value differs from what it filled (the user changed or cleared them). */
export interface UserEdit { fieldId: string; kind: "changed" | "cleared"; question: string; current: string }
export interface UserEditsResult { ok: boolean; edits: UserEdit[] }

/**
 * Pure helpers in src/features/autofill/corrections.ts (panel side; agent 1 implements, agent 2 tests):
 *
 *   isSensitiveQuestion(question: string): boolean
 *     true for government IDs, passports, payment/bank, one-time/verification codes, passwords,
 *     demographics, legal/consent questions — the same families content.ts excludes.
 *   meaningKey(question: string): string
 *     normalised form used for meaning-based matching (case, punctuation, stop words, synonyms such as
 *     "mobile"→"phone", "e-mail"→"email", "years of experience"→"experience years", "notice period"→"notice").
 *   findSavedAnswer(answers: SavedAnswer[], question: string, minScore = 0.8): { answer: SavedAnswer; score: number } | undefined
 *     best saved answer by meaning; never returns an answer for a sensitive question.
 *   recordCorrection(answers: SavedAnswer[], input: { question: string; corrected: string; source: AnswerSource }, now?: string): SavedAnswer[]
 *     adds or updates the saved answer; returns `answers` unchanged when the question is sensitive or the
 *     corrected value is empty.
 *   markWrong(answers: SavedAnswer[], question: string): SavedAnswer[]
 *     removes the saved answer matching `question` by meaning (the user said it was wrong, no fix given).
 */
export const CORRECTION_MIN_SCORE = 0.8;

// ---------- e2e harness keys (rjf-expected JSON in fixtures) ----------

/**
 * New optional keys, read by e2e/harness.ts (agent 1 adds support):
 *   "continue": { "expect": "clicked", "label": "Next" } | { "expect": "refused" }
 *       after the normal fill+verify, sends RJF_CONTINUE_PAGE and checks the result; "refused" also
 *       asserts no click happened (window.__rjfClicks stays empty for submit-like controls).
 *   "userEdits": { "<selector>": "<new value or empty string>" }
 *       after the fill, sets these values as a user would (input/change events), then sends
 *       RJF_USER_EDITS and expects exactly these selectors reported (changed/cleared), then sends
 *       RJF_UNDO_FIELDS and expects the user-edited values to be KEPT while untouched fields revert.
 */
export type HarnessContinueSpec = { expect: "clicked"; label: string } | { expect: "refused" };
