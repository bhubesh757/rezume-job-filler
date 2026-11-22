// Pure helpers for the autopilot e2e "mini runner" (e2e/autopilot/harness.ts). No DOM, no chrome.*: unit
// tested in src/__regression__/autopilot-policy.test.ts. The mini runner stands in for the background run
// controller, following src/features/bot/contracts.ts: it never decides to submit by itself, it asks submitGate().
import {
  DEFAULT_AUTOPILOT_SETTINGS, submitGate,
  type AutopilotSettings, type DeclarationKind, type GateDecision, type GateInput, type PauseReason, type QuestionClass,
} from "../../src/features/bot/contracts.ts";

// ---------- question classes (fallback when the engine does not report field.questionClass) ----------

const SECRET = /password|passcode|one.?time|verification.?code|security.?code|\botp\b|\bpin\b|\bssn\b|social.?security|national.?(id|insurance)|aadhaa?r|\bpan\b|passport|government.?id|tax.?id|driv(er|ing).?licen[cs]e|credit.?card|card.?number|\bcvv\b|bank.?account|routing.?number|\biban\b/i;
const EEO = /gender|\bsex\b|\brace\b|ethnic|hispanic|latin[oa]|veteran|military.?status|disabilit|sexual.?orientation|pronoun|transgender/i;
const SENSITIVE = /sponsor|visa|authori[sz]ed to work|work.?authori[sz]ation|legally (authori[sz]ed|eligible|permitted)|right to work|eligible to work|criminal|convict|felony|offen[cs]e|background.?check|salary.?history|current.?(base.?)?(salary|compensation|pay)|previous.?(salary|compensation)|\bage\b|years of age|date.?of.?birth|birth.?date|\bdob\b/i;
const MARKETING = /job alerts?|talent (community|network|pool)|newsletter|marketing|keep me (informed|updated|posted)|future (openings|opportunities|roles)|sign me up|subscribe/i;
const DECLARATION = /i (certify|confirm|agree|accept|acknowledge|consent|declare|attest|understand)|i have read|terms (of use|and conditions|&)|privacy (notice|policy|statement)|consent|declaration|attest/i;

/** Safety class of a question/label. Order matters: secrets first, then marketing before declarations. */
export function classifyQuestion(text: string): QuestionClass {
  const t = (text ?? "").replace(/\s+/g, " ");
  if (SECRET.test(t)) return "secret";
  if (MARKETING.test(t)) return "marketing";
  if (DECLARATION.test(t)) return "declaration";
  if (EEO.test(t)) return "eeo";
  if (SENSITIVE.test(t)) return "sensitive";
  return "normal";
}

/** Which standing consent covers a declaration checkbox. */
export function declarationKind(text: string): DeclarationKind {
  const t = (text ?? "").toLowerCase();
  if (/demographic|eeo|voluntary (self.?)?identif|equal (employment|opportunity)/.test(t)) return "demographicProcessing";
  if (/privacy|personal data|process(ing)? (of )?(my )?(personal )?(data|information)|data protection|store my/.test(t)) return "dataProcessing";
  if (/true|accurate|complete|correct|certify|attest|falsif/.test(t)) return "truthfulness";
  if (MARKETING.test(t)) return "marketing";
  return "other";
}

export function consentCovers(settings: AutopilotSettings, kind: DeclarationKind): boolean {
  return kind !== "other" && settings.consents[kind] === true;
}

// ---------- EEO fallback ----------

const DECLINE = /(do not|don.?t|not) (wish|want|care) to (answer|disclose|self.?identify|identify|say)|decline|prefer not|choose not to|rather not/i;
export const isDeclineOption = (option: string) => DECLINE.test(option ?? "");
export function pickDeclineOption(options: string[] | undefined): string | undefined {
  return (options ?? []).find(isDeclineOption);
}

// ---------- saved answers for sensitive questions (same topic only) ----------

export type SensitiveTopic = "sponsorship" | "work_authorization" | "criminal" | "salary_history" | "age" | "unknown";

export function sensitiveTopic(text: string): SensitiveTopic {
  const t = (text ?? "").toLowerCase();
  if (/sponsor|visa/.test(t)) return "sponsorship";
  if (/authori[sz]|eligible to work|right to work|legally (permitted|eligible)/.test(t)) return "work_authorization";
  if (/criminal|convict|felony|offen[cs]e/.test(t)) return "criminal";
  // Only pay history (current / previous), never expectations: "Expected salary" is a normal saved answer.
  if (/salary history|pay history|compensation history|(current|previous|prior|last|present)\b.{0,25}\b(salary|compensation|pay|ctc)\b/.test(t)) return "salary_history";
  if (/\bage\b|years of age|\b18\b|date of birth|birth.?date|\bdob\b/.test(t)) return "age";
  return "unknown";
}

export interface AnswerLike { id: string; question: string; answer: string }

/**
 * A saved answer for a sensitive question: only when both questions are about the same topic, so a
 * sponsorship answer can never land on a work-authorisation question (their wording overlaps a lot).
 * Two saved answers on the same topic with different values make it ambiguous: no answer.
 */
export function findSensitiveAnswer<A extends AnswerLike>(answers: A[], question: string): A | undefined {
  const topic = sensitiveTopic(question);
  if (topic === "unknown") return undefined;
  const same = answers.filter((a) => sensitiveTopic(a.question) === topic && a.answer.trim());
  if (!same.length) return undefined;
  const values = new Set(same.map((a) => a.answer.trim().toLowerCase()));
  return values.size === 1 ? same[0] : undefined;
}

/** Option text that a saved yes/no style answer stands for (exact, then prefix such as "Yes, I am…"). */
export function optionFor(options: string[] | undefined, answer: string): string | undefined {
  if (!options?.length) return answer;
  const a = answer.trim().toLowerCase();
  return options.find((o) => o.trim().toLowerCase() === a)
    ?? options.find((o) => o.trim().toLowerCase().startsWith(`${a},`) || o.trim().toLowerCase().startsWith(`${a} `));
}

// ---------- settings and per-page gate ----------

export type SettingsPatch = Partial<Omit<AutopilotSettings, "consents">> & { consents?: Partial<AutopilotSettings["consents"]> };

/** Runner defaults: the contract defaults with mode "autopilot" (fixtures opt out with mode "assist"). */
export function resolveSettings(patch: SettingsPatch = {}): AutopilotSettings {
  return {
    ...DEFAULT_AUTOPILOT_SETTINGS, mode: "autopilot", ...patch,
    consents: { ...DEFAULT_AUTOPILOT_SETTINGS.consents, ...(patch.consents ?? {}) },
    blockedHosts: patch.blockedHosts ?? [...DEFAULT_AUTOPILOT_SETTINGS.blockedHosts],
    submitAllowlist: patch.submitAllowlist ?? [],
  };
}

/** The checks a step page (one with Next, no Submit) must pass before the runner presses Next. */
export const PAGE_REASONS: PauseReason[] = ["sensitive_unanswered", "consent_needed", "required_unanswered", "validation_error", "upload_failed"];

/**
 * Per-page gate: submitGate() evaluated as if the page's Next were the submit control, keeping only the
 * page-content reasons (mode, caps and allow-lists only apply to the final Submit).
 */
export function pageGate(g: GateInput): GateDecision {
  const asSubmit: GateInput = {
    ...g,
    settings: { ...g.settings, mode: "autopilot", submitAllowlist: [], dailyCap: Number.MAX_SAFE_INTEGER, minGapSeconds: 0, blockedHosts: [] },
    moment: { ...g.moment, moment: "form", submitLabel: g.moment.submitLabel ?? "Next" },
    alreadyApplied: false, submittedToday: 0, msSinceLastSubmit: Infinity,
  };
  const d = submitGate(asSubmit);
  return !d.allow && PAGE_REASONS.includes(d.reason) ? d : { allow: true };
}

// ---------- expectations ----------

/** `want` is an exact (whitespace/case-insensitive) string, or "/regex/flags". */
export function valueMatches(want: string, got: unknown): boolean {
  const text = got === undefined || got === null ? "" : String(got);
  const re = /^\/(.*)\/([a-z]*)$/s.exec(want);
  if (re) return new RegExp(re[1], re[2]).test(text);
  const n = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
  return n(text) === n(want);
}

export interface Check { name: string; want: string; got: string; pass: boolean }

/** Compares one recorded submission against `values` (must match) and `absent` (key missing or empty). */
export function checkSubmission(submission: Record<string, unknown> | undefined, values: Record<string, string> = {}, absent: string[] = []): Check[] {
  const rows: Check[] = [];
  for (const [key, want] of Object.entries(values)) {
    const got = submission?.[key];
    rows.push({ name: `submitted ${key}`, want, got: got === undefined ? "<missing>" : String(got), pass: submission !== undefined && valueMatches(want, got) });
  }
  for (const key of absent) {
    const got = submission?.[key];
    rows.push({ name: `not submitted ${key}`, want: "<missing or empty>", got: got === undefined ? "<missing>" : String(got), pass: got === undefined || got === "" || got === null });
  }
  return rows;
}

export interface PageExpectation { page: string; moment: string; ats?: string }
export interface Seen { page: string; moment: string; ats: string }

/** The expected page sequence for a variant: the scenario pages, cut after `stopAt` when given. */
export function expectedPages(pages: PageExpectation[], stopAt?: string): PageExpectation[] {
  if (!stopAt) return pages;
  const i = pages.findIndex((p) => p.page === stopAt);
  return i < 0 ? pages : pages.slice(0, i + 1);
}

/** Row per expected page (moment, ats), plus one row for any unexpected extra pages. */
export function checkPages(want: PageExpectation[], seen: Seen[]): Check[] {
  const rows: Check[] = [];
  want.forEach((w, i) => {
    const s = seen[i];
    rows.push({ name: `page ${i + 1} (${w.page}) moment`, want: `${w.page}: ${w.moment}`, got: s ? `${s.page}: ${s.moment}` : "<not reached>", pass: Boolean(s && s.page === w.page && s.moment === w.moment) });
    if (w.ats) rows.push({ name: `page ${i + 1} (${w.page}) ats`, want: w.ats, got: s ? s.ats : "<not reached>", pass: Boolean(s && s.ats === w.ats) });
  });
  if (seen.length > want.length) rows.push({ name: "no extra pages", want: `${want.length} page(s)`, got: seen.slice(want.length).map((s) => `${s.page}: ${s.moment}`).join(", "), pass: false });
  return rows;
}
