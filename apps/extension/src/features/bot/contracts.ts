// Shared contract for Autopilot (v0.11): the automated apply loop. Owned by the integrator; agents implement
// against it and change it only through the integrator. Pure types + pure functions only (no chrome.*, no DOM),
// so the page engine (content.ts), the background run controller and the panel can all import it.
//
// Loop: detect → open (Apply door) → read → map → fill → verify → advance (Next) → … → submit → confirm → record.
// The bot never: solves or bypasses CAPTCHAs / bot checks; types passwords, one-time codes or payment/government
// ids; creates accounts; invents answers to eligibility, legal, sponsorship or salary-history questions; ticks
// legal declarations without a standing consent; runs on blocked hosts (LinkedIn by default). Each of those is a
// PAUSE with a reason; the run resumes by itself when the page changes past it.

// ---------- settings ----------

export type AutopilotMode = "off" | "assist" | "autopilot";
//   off       – nothing automatic (v0.10 behaviour: user presses Scan/Fill)
//   assist    – detect, open, read and fill automatically; the user presses Submit
//   autopilot – assist + presses Submit when submitGate() allows it

export interface StandingConsents {
  /** "I certify the information is true and complete" style declarations. */
  truthfulness: boolean;
  /** Consent to the employer processing/storing application data (privacy notice acknowledgement). */
  dataProcessing: boolean;
  /** Consent to process voluntary demographic (EEO) answers. */
  demographicProcessing: boolean;
  /** Marketing / talent-community / job-alert opt-ins. Default false; never needed to apply. */
  marketing: boolean;
}

export interface AutopilotSettings {
  mode: AutopilotMode;
  /** Free-text answers drafted by AI (grounded in profile facts) may be submitted without review. */
  allowAiDrafts: boolean;
  consents: StandingConsents;
  /** What to answer for voluntary EEO questions when no saved answer exists. */
  eeoFallback: "decline" | "pause";
  /** Max automatic submissions per local day. */
  dailyCap: number;
  /** Minimum gap between two automatic submissions (seconds). */
  minGapSeconds: number;
  /** Hosts where nothing runs automatically (suffix match). */
  blockedHosts: string[];
  /** When non-empty, autopilot submits only on these hosts (suffix match); other hosts run as "assist". */
  submitAllowlist: string[];
  /** Max pages (Next presses) per application before pausing. */
  maxSteps: number;
}

export const DEFAULT_AUTOPILOT_SETTINGS: AutopilotSettings = {
  mode: "assist",
  allowAiDrafts: false,
  consents: { truthfulness: false, dataProcessing: false, demographicProcessing: false, marketing: false },
  eeoFallback: "decline",
  dailyCap: 25,
  minGapSeconds: 90,
  blockedHosts: ["linkedin.com"],
  submitAllowlist: [],
  maxSteps: 12,
};

export const AUTOPILOT_SETTINGS_KEY = "rezume.autopilot.settings.v1";
export const AUTOPILOT_RUNS_KEY = "rezume.autopilot.runs.v1";

export function hostMatches(host: string, patterns: string[]): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  return patterns.some((p) => { const s = p.trim().toLowerCase().replace(/^\*\./, ""); return Boolean(s) && (h === s || h.endsWith(`.${s}`)); });
}

// ---------- page moments (what kind of page is this?) ----------

export type PageMoment =
  | "posting"            // a job description with an Apply door and no form yet
  | "chooser"            // "Apply manually / Autofill with résumé / Use last application" (Workday) or similar
  | "sign_in"            // sign-in wall (password field / SSO buttons)
  | "create_account"     // account creation (password + confirm, terms)
  | "verification"       // email / SMS one-time code step
  | "captcha"            // visible CAPTCHA or bot challenge
  | "form"               // an application step with questions
  | "review"             // final review page (summary, Submit visible, few/no inputs)
  | "confirmation"       // "thank you / application received"
  | "closed"             // posting closed / no longer accepting
  | "email_apply"        // apply by email only
  | "unknown";

export type AtsSystem =
  | "workday" | "greenhouse" | "lever" | "ashby" | "smartrecruiters" | "icims" | "successfactors" | "taleo"
  | "workable" | "bamboohr" | "jobvite" | "recruitee" | "teamtailor" | "personio" | "breezy" | "rippling"
  | "oracle_hcm" | "eightfold" | "phenom" | "keka" | "darwinbox" | "zoho_recruit" | "generic";

export interface MomentResult {
  moment: PageMoment;
  ats: AtsSystem;
  confidence: "high" | "medium" | "low";
  /** Short evidence strings (for logs), e.g. ["password input", "button: Sign In"]. */
  signals: string[];
  /** Wizard progress when the page shows it ("Step 2 of 5"). */
  step?: { index: number; total?: number; title?: string };
  /** Visible control counts. */
  counts: { inputs: number; required: number; requiredEmpty: number; buttons: number };
  /** The submit-like control on this page, if one is identified (text only). */
  submitLabel?: string;
  /** Validation errors currently shown on the page (first few, trimmed). */
  errors: string[];
}

/**
 * Background → page (top frame): classify the current page. Response: `{ ok: true, moment: MomentResult }`.
 * When `gateToken` is present the engine ARMS it for one RJF_SUBMIT_PAGE on the same URL within 60 s.
 */
export interface MomentRequest { type: "RJF_PAGE_MOMENT"; gateToken?: string }

// ---------- submit (engine side) ----------

/**
 * Background → top frame: press the page's Submit control. The engine re-checks on its own that this is a
 * single, visible, enabled submit control of a form whose required fields are all filled, and that no CAPTCHA
 * is shown; otherwise it refuses. `gateToken` must equal the token the background computed for this run/page.
 */
export interface SubmitRequest { type: "RJF_SUBMIT_PAGE"; gateToken: string; expectLabel?: string }
// Token handshake: the engine refuses unless gateToken equals the token armed by the last RJF_PAGE_MOMENT,
// armed ≤ 60 s ago on the same location.href; the token is consumed by the press.
//
// RJF_FILL_FIELDS item semantics for Autopilot: a checkbox takes value "true" (tick) / "false" (untick);
// an EEO select/radio/combobox item may carry `eeoDecline: true` to pick the decline / prefer-not-to-say option.
// Scans report declaration/EEO/sensitive questions with `qclass` (+ `declaration` for checkboxes); secrets are
// never fillable, and the manual panel flow never pre-selects non-"normal" classes.
export type SubmitOutcome = "confirmed" | "step_advanced" | "validation_error" | "captcha" | "navigated_unconfirmed" | "no_change" | "refused";
export interface SubmitResult { ok: boolean; outcome: SubmitOutcome; pressed?: string; reason?: string; errors?: string[] }

// ---------- run state machine (background) ----------

export type RunState =
  | "detecting" | "opening" | "reading" | "mapping" | "filling" | "verifying" | "advancing"
  | "ready_to_submit" | "submitting" | "confirming"
  | "paused" | "done" | "failed" | "stopped";

export type PauseReason =
  | "sign_in" | "create_account" | "verification" | "captcha"
  | "required_unanswered"      // a required question has no approved answer
  | "sensitive_unanswered"     // eligibility / legal / sponsorship / salary-history question without a saved answer
  | "consent_needed"           // a required declaration without a standing consent
  | "validation_error"         // the site rejected values and refilling did not fix it
  | "upload_failed"            // résumé could not be attached
  | "duplicate"                // already applied to this posting
  | "daily_cap" | "too_soon"   // submission limits
  | "blocked_host"             // host is in blockedHosts
  | "assist_mode"              // mode is assist: submit is the user's
  | "max_steps"                // more pages than maxSteps
  | "unknown_page"             // could not tell what the page wants
  | "user_stopped";

export interface RunEvent { at: string; state: RunState; note: string }

export interface AutopilotRun {
  id: string;
  tabId: number;
  /** postingKey() of the application URL (host + path, lowercased, no query). */
  postingKey: string;
  url: string;
  title: string;
  company: string;
  ats: AtsSystem;
  state: RunState;
  pause?: { reason: PauseReason; detail: string; questions?: string[] };
  step: number;
  filled: number;
  leftForYou: number;
  startedAt: string;
  updatedAt: string;
  submittedAt?: string;
  confirmedAt?: string;
  /** Capped log (last 200 events). */
  events: RunEvent[];
}

export const PAUSE_TEXT: Record<PauseReason, string> = {
  sign_in: "Sign in on the page. Autopilot carries on by itself once you're in.",
  create_account: "This site needs an account. Create it on the page (Autopilot never types passwords), then it carries on.",
  verification: "Enter the code the site sent you. Autopilot carries on after.",
  captcha: "The site is showing a robot check. Complete it on the page; Autopilot never solves these.",
  required_unanswered: "Some required questions have no answer you've approved. Answer them on the page or save answers, then Resume.",
  sensitive_unanswered: "A required eligibility, legal or salary question has no saved answer. Answer it yourself; Autopilot never guesses these.",
  consent_needed: "A required declaration needs your agreement. Tick it on the page, or turn on that standing consent in Autopilot settings.",
  validation_error: "The site rejected some answers and refilling didn't fix them. Check the marked fields.",
  upload_failed: "Your résumé couldn't be attached. Attach it on the page, then Resume.",
  duplicate: "You've already applied to this posting. Autopilot won't send a second application.",
  daily_cap: "Today's Autopilot limit is reached. It resumes tomorrow, or raise the limit in settings.",
  too_soon: "Waiting a little between applications.",
  blocked_host: "Autopilot is off for this site.",
  assist_mode: "Everything is filled. Review it and press Submit on the page (Autopilot mode presses it for you).",
  max_steps: "This application has more pages than the Autopilot limit. Finish it on the page.",
  unknown_page: "Autopilot couldn't tell what this page wants. Continue on the page; it picks up again on the next step.",
  user_stopped: "Stopped.",
};

// ---------- the submit gate (pure; the single place that decides) ----------

export interface GateInput {
  settings: AutopilotSettings;
  host: string;
  moment: MomentResult;
  /** Required fields still empty after fill + verify. */
  requiredEmpty: number;
  /** Required questions classified sensitive (eligibility/legal/sponsorship/salary history) without a saved answer. */
  sensitiveUnanswered: number;
  /** Required declarations (checkboxes) not covered by a standing consent and left unticked. */
  consentsNeeded: number;
  /** Values filled from AI drafts that the user has not approved. */
  unapprovedAiValues: number;
  /** Fields the engine wrote whose read-back does not match. */
  unverified: number;
  /** A résumé upload field exists and is required. */
  resumeRequired: boolean;
  resumeAttached: boolean;
  alreadyApplied: boolean;
  submittedToday: number;
  /** ms since the last automatic submission (Infinity if none). */
  msSinceLastSubmit: number;
}

export type GateDecision = { allow: true } | { allow: false; reason: PauseReason; detail: string };

export function submitGate(g: GateInput): GateDecision {
  const no = (reason: PauseReason, detail: string): GateDecision => ({ allow: false, reason, detail });
  if (hostMatches(g.host, g.settings.blockedHosts)) return no("blocked_host", g.host);
  if (g.alreadyApplied) return no("duplicate", "posting already submitted");
  const m = g.moment.moment;
  if (m === "captcha") return no("captcha", "challenge visible");
  if (m === "sign_in" || m === "create_account" || m === "verification") return no(m, "account step");
  if (m !== "form" && m !== "review") return no("unknown_page", `moment=${m}`);
  if (!g.moment.submitLabel) return no("unknown_page", "no single submit control");
  if (g.sensitiveUnanswered > 0) return no("sensitive_unanswered", `${g.sensitiveUnanswered} sensitive question(s)`);
  if (g.consentsNeeded > 0) return no("consent_needed", `${g.consentsNeeded} declaration(s)`);
  if (g.requiredEmpty > 0 || g.moment.counts.requiredEmpty > 0) return no("required_unanswered", `${Math.max(g.requiredEmpty, g.moment.counts.requiredEmpty)} required field(s) empty`);
  if (g.unverified > 0 || g.moment.errors.length > 0) return no("validation_error", g.moment.errors[0] ?? `${g.unverified} unverified field(s)`);
  if (g.resumeRequired && !g.resumeAttached) return no("upload_failed", "résumé not attached");
  if (g.unapprovedAiValues > 0 && !g.settings.allowAiDrafts) return no("required_unanswered", `${g.unapprovedAiValues} AI draft(s) need approval`);
  if (g.settings.mode !== "autopilot") return no("assist_mode", "mode is assist");
  if (g.settings.submitAllowlist.length && !hostMatches(g.host, g.settings.submitAllowlist)) return no("assist_mode", "host not in submit allow-list");
  if (g.submittedToday >= g.settings.dailyCap) return no("daily_cap", `${g.submittedToday}/${g.settings.dailyCap}`);
  if (g.msSinceLastSubmit < g.settings.minGapSeconds * 1000) return no("too_soon", `${Math.ceil((g.settings.minGapSeconds * 1000 - g.msSinceLastSubmit) / 1000)}s`);
  return { allow: true };
}

// ---------- question safety classes (used by mapping and the gate) ----------

export type QuestionClass =
  | "secret"        // password, OTP, card, bank, government id, passport, SSN/Aadhaar/PAN → never written
  | "sensitive"     // work authorisation, sponsorship, criminal record, salary history, age/DOB → saved answer only
  | "eeo"           // gender, race/ethnicity, veteran, disability, sexual orientation, pronouns → saved answer or eeoFallback
  | "declaration"   // "I certify / I agree / I acknowledge / consent" checkboxes → standing consents only
  | "marketing"     // job alerts, talent community, newsletter → consents.marketing only (default: leave unticked)
  | "normal";

/** Declaration kinds, to decide which standing consent covers a checkbox. */
export type DeclarationKind = keyof StandingConsents | "other";

// ---------- messages (summary) ----------
// Page engine (content.ts), new:   RJF_PAGE_MOMENT → MomentResult · RJF_SUBMIT_PAGE → SubmitResult
//                                  RJF_OPEN_APPLICATION (v0.9.1) · existing scan/fill/verify/continue/attach messages.
// Background, new:                 RJF_AUTOPILOT_START {tabId?} · RJF_AUTOPILOT_STOP · RJF_AUTOPILOT_RESUME
//                                  RJF_AUTOPILOT_STATUS → { run?: AutopilotRun } · broadcast RJF_AUTOPILOT_UPDATE {run}
// Panel:                           switches to the Autofill tab on RJF_FORM_DETECTED / RJF_AUTOPILOT_UPDATE.
