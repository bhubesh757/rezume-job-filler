// Question safety classes for Autopilot, decided before any value is chosen. Pure functions (no chrome, no DOM).
// The page engine may already send `qclass` / `declaration` on a scanned field; when it does, that wins. These
// rules are the fallback so the run controller stays safe with an older engine.
import { matchOption, questionSimilarity, type SavedAnswer, type ScannedField } from "../autofill/chrome-api";
import type { DeclarationKind, QuestionClass } from "./contracts";

/** A scanned field as the run controller sees it: the engine may add the optional safety hints. */
export type BotField = ScannedField & { qclass?: QuestionClass; declaration?: DeclarationKind; maxLength?: number };

const SECRET = /password|passwd|passcode|\botp\b|one.?time.?(code|password|passcode|pin)|verification.?(code|pin)|security.?(code|pin|question)|\b2fa\b|\bmfa\b|sms.?code|\bssn\b|social.?security|national.?(id|insurance)|aadhaa?r|\bpan\b.?(card|number|no\b|num\b|#|details|id\b)|^\W*pan\W*$|permanent account number|\buan\b|\bepf\b|\besic\b|\bifsc\b|passport|government.?id|tax.?(id|number)|\btin\b|driv(er|ing).?licen[cs]e|credit.?card|debit.?card|card.?number|\bcvv\b|\bcvc\b|expiry|bank.?(account|details)|account.?number|routing.?number|sort.?code|\biban\b|\bswift\b/i;
const MARKETING = /job.?alert|talent.?(community|network|pool|pipeline)|newsletter|marketing|keep me (informed|updated|posted)|future (job )?(opportunit|opening|role|vacanc)|subscribe|(send|receive) (me )?(emails?|updates|news|sms|text messages)/i;
const DECLARATION = /\bi (hereby )?(agree|accept|acknowledge|certify|confirm|consent|understand|declare|attest)|\bagree to\b|terms.?(and|&|of).?(conditions|use|service)|privacy.?(policy|notice|statement)|\bconsent\b|\bdeclar(e|ation)\b|\battest/i;
const EEO = /\bgender\b|\bsex\b|pronoun|\brace\b|ethnic|hispanic|latin[oax]|veteran|military.?status|disabilit|sexual.?orientation|\blgbt|transgender|demographic|self.?identif|\beeo\b|equal.?(employment|opportunit)/i;
/** Pay questions other than an expected/desired figure: a bare "CTC" on Indian forms means current CTC. */
const PAY_WORDS = /\b(ctc|salary|salaries|compensation|package|remuneration|emoluments)\b|\bcctc\b|last.?drawn/i;
const EXPECTED_PAY = /expect|\bectc\b|desired|expectation|target|asking|preferred|anticipated|range for (this|the) (role|position)/i;
const currentPay = (t: string): boolean => PAY_WORDS.test(t) && !EXPECTED_PAY.test(t);
const SENSITIVE = /work.?(permit|authori[sz]ation)|authori[sz]ed to work|legally (authori[sz]ed|eligible|able)|eligib(le|ility) to work|right to work|sponsor|\bvisa\b|immigration|citizenship|\bcitizen\b|criminal|convict|felony|misdemeanou?r|background.?check|salary.?history|(current|previous|last|present).?(salary|compensation|ctc|pay|base)|date.?of.?birth|birth.?date|\bdob\b|\bage\b|over (the age of )?(16|18|21)|at least (16|18|21)|(16|18|21) years|non.?compete|security.?clearance|marital/i;

const text = (f: BotField) => [f.question, f.label, f.name, f.placeholder, f.autocomplete, f.inputType].filter(Boolean).join(" ");

/** The safety class of a question. The engine's hint wins; otherwise local rules (secret beats everything). */
export function classifyQuestion(field: BotField): QuestionClass {
  if (field.qclass) return field.qclass;
  const t = text(field);
  if (SECRET.test(t) || field.inputType === "password") return "secret";
  const tickable = field.kind === "checkbox" || field.inputType === "checkbox";
  if (tickable && MARKETING.test(t)) return "marketing";
  if (tickable && DECLARATION.test(t)) return "declaration";
  if (EEO.test(t)) return "eeo";
  if (SENSITIVE.test(t) || currentPay(t)) return "sensitive";
  if (DECLARATION.test(t) && (tickable || isAgreeChoice(field))) return "declaration";
  return "normal";
}

const isAgreeChoice = (f: BotField) => Boolean(f.options?.length) && f.options!.some((o) => AGREE.test(o));

/** Which standing consent covers a declaration. Anything else is "other" (never covered). */
export function declarationKind(field: BotField): DeclarationKind {
  if (field.declaration) return field.declaration;
  const t = text(field);
  if (MARKETING.test(t)) return "marketing";
  if (/demographic|eeo|voluntary (self|disclosure)|self.?identif|diversity/i.test(t)) return "demographicProcessing";
  if (/privacy|personal (data|information)|data (protection|processing)|process(ing)? (of )?my (data|information)|gdpr|store|retain|retention/i.test(t)) return "dataProcessing";
  if (/true|accurate|complete|correct|truthful|falsif|misrepresent|omission/i.test(t)) return "truthfulness";
  return "other";
}

const AGREE = /^\s*(yes\b|i (hereby )?(agree|accept|acknowledge|certify|confirm|consent|understand)|agree\b|accept\b|acknowledged?\b|confirm(ed)?\b|i have read)/i;
const DISAGREE = /\b(no|not|don'?t|do not|decline|disagree|refuse)\b/i;

/** The "I agree" option of a declaration asked as a choice, when exactly one option reads that way. */
export function pickAgree(options: string[] | undefined): string | undefined {
  const hits = (options ?? []).filter((o) => AGREE.test(o) && !DISAGREE.test(o.replace(/^\s*yes\b/i, "")));
  return hits.length === 1 ? hits[0] : undefined;
}

const DECLINE = /decline|prefer not|rather not|do not wish|don'?t wish|choose not|not (to )?(say|disclose|answer|specify|identify)|wish not|no answer|not declared|undisclosed/i;

/** The "decline to answer" option of a voluntary EEO question (first one, by the order on the page). */
export function pickDecline(options: string[] | undefined): string | undefined {
  return (options ?? []).find((o) => DECLINE.test(o));
}

// ---------- standing answers (saved answers to eligibility and EEO questions) ----------

/** Same-topic groups: a saved answer applies to any wording of the same topic, and never across topics. */
const TOPICS: Array<[string, RegExp]> = [
  ["sponsorship", /sponsor|\bvisa\b|h-?1b/i],
  ["work_authorization", /work.?(permit|authori[sz]ation)|authori[sz]ed to work|legally (authori[sz]ed|eligible|able) to work|eligib(le|ility) to work|right to work/i],
  ["citizenship", /citizenship|\bcitizen\b/i],
  ["criminal", /criminal|convict|felony|misdemeanou?r/i],
  ["background_check", /background.?check/i],
  ["age", /\bage\b|over (the age of )?(16|18|21)|at least (16|18|21)|(16|18|21) years|date.?of.?birth|birth.?date|\bdob\b/i],
  ["salary_history", /salary.?history|(current|previous|last|present).?(salary|compensation|ctc|pay|base)/i],
  ["security_clearance", /security.?clearance/i],
  ["non_compete", /non.?compete/i],
  ["hispanic", /hispanic|latin[oax]/i],
  ["race", /\brace\b|ethnic/i],
  ["gender", /\bgender\b|\bsex\b(?!ual)/i],
  ["pronouns", /pronoun/i],
  ["orientation", /sexual.?orientation|\blgbt/i],
  ["transgender", /transgender/i],
  ["veteran", /veteran|military.?status/i],
  ["disability", /disabilit/i],
];
export const topicOf = (question: string) => TOPICS.find(([, re]) => re.test(question))?.[0];

/**
 * The user's saved answer for a sensitive or EEO question: the same topic is required (so a sponsorship answer
 * never answers a work-authorisation question), then the closest wording. Choice fields need a matching option.
 */
export function findStandingAnswer(answers: SavedAnswer[], field: BotField): { value: string; question: string } | undefined {
  const question = field.question || field.label.split(" · ")[0] || "";
  const topic = topicOf(question);
  if (!topic) return undefined;
  let best: { answer: SavedAnswer; score: number } | undefined;
  for (const a of answers) {
    if (!a?.question || !a.answer?.trim() || topicOf(a.question) !== topic) continue;
    const score = 0.5 + questionSimilarity(a.question, question) / 2;
    if (!best || score > best.score) best = { answer: a, score };
  }
  if (!best) return undefined;
  const choice = ["select", "radio", "combobox"].includes(field.kind ?? "") || field.inputType === "select" || field.inputType === "radio";
  if (isGroupedTick(field)) {
    const value = matchMulti(field.options, best.answer.answer);
    return value ? { value, question: best.answer.question } : undefined;
  }
  if (choice && field.options?.length) {
    const option = matchOption(field.options, best.answer.answer);
    return option ? { value: option, question: best.answer.question } : undefined;
  }
  return { value: best.answer.answer, question: best.answer.question };
}

/** A multi-choice question asked as several tick boxes sharing one name. */
export const isGroupedTick = (f: BotField) => (f.kind === "checkbox" || f.inputType === "checkbox") && (f.options?.length ?? 0) > 1;

/** "A; B" (the engine's grouped-checkbox / multi-select value) when every part of the answer matches an option. */
export function matchMulti(options: string[] | undefined, answer: string): string | undefined {
  const parts = answer.split(/\s*[;\n]\s*/).map((p) => p.trim()).filter(Boolean);
  if (!parts.length || !options?.length) return undefined;
  const picked = parts.map((p) => matchOption(options, p));
  return picked.every(Boolean) ? [...new Set(picked as string[])].join("; ") : undefined;
}

/** Starter questions offered in Autopilot settings, so eligibility and EEO answers can be saved once. */
export const STANDING_QUESTIONS: Array<{ topic: string; question: string; hint: string }> = [
  { topic: "work_authorization", question: "Are you legally authorized to work in this country?", hint: "Yes / No" },
  { topic: "sponsorship", question: "Will you now or in the future require visa sponsorship?", hint: "Yes / No" },
  { topic: "age", question: "Are you at least 18 years of age?", hint: "Yes / No" },
  { topic: "gender", question: "Gender", hint: "e.g. Male, Female, Decline to self-identify" },
  { topic: "hispanic", question: "Are you Hispanic or Latino?", hint: "Yes / No / Decline" },
  { topic: "race", question: "Race / ethnicity", hint: "As the form words it, or Decline" },
  { topic: "veteran", question: "Veteran status", hint: "e.g. I am not a protected veteran" },
  { topic: "disability", question: "Disability status", hint: "e.g. No, I do not have a disability" },
];
