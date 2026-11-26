// Learning from corrections: meaning-based matching of saved answers, and turning the user's own edits into
// saved answers. Pure functions (panel side). Sensitive questions are never matched, saved or suggested.
// This module cannot import content.ts (separate bundle), so it carries its own sensitive-question rules.
import type { AnswerSource } from "./contracts";
import type { SavedAnswer } from "./chrome-api";

/** Government IDs, passports, payment/bank, one-time codes, passwords, demographics, legal and consent questions. */
const SENSITIVE = /password|passwd|passcode|\botp\b|one.?time.?(code|password|passcode|pin|token)|verification.?(code|pin|token)|verify.?code|confirmation.?code|auth(entication|orization)?.?code|access.?code|security.?(code|pin|question)|\b2fa\b|\bmfa\b|two.?(factor|step)|multi.?factor|\bpin\b(?!\s*-?code)|pin.?number|sms.?code|\btotp\b|\bssn\b|social.?security|national.?id|national.?insurance|aadhaa?r|\bpan\b.?(card|number|no\b|num\b|#|details|id\b)|^\W*pan\W*$|permanent account number|\buan\b|\bepf\b|\besic\b|\bifsc\b|passport|government.?id|tax.?id|driv(er|ing).?licen[cs]e|credit.?card|debit.?card|card.?number|\bcvv\b|\bcvc\b|expiry|payment|bank.?(account|details|name)|account.?number|routing.?number|sort.?code|\biban\b|swift|\brace\b|ethnic|gender|pronoun|sexual.?orientation|disabilit|veteran|military.?status|religio|date.?of.?birth|birth.?date|\bdob\b|\bage\b|marital|citizenship|visa|work.?(permit|authori[sz]ation)|authori[sz]ed to work|legally (authori[sz]ed|eligible)|sponsor(ship)?|criminal|convict|felony|background.?check|demographic|self.?identif|consent|captcha|i (agree|accept|acknowledge|certify|confirm)|agree to|terms.?(and|&).?conditions|privacy.?policy|salary.?history|current.?(annual.?|fixed.?|yearly.?)?(salary|compensation|ctc|package)|\bcctc\b|previous.?(salary|compensation)/i;

/** Pay questions other than an expected/desired figure ("CTC", "Total CTC", "Salary (current)", "Last drawn"): on
 * Indian forms a bare "CTC" means current CTC. Never filled from profile, never learned. */
const PAY_WORDS = /\b(ctc|salary|salaries|compensation|package|remuneration|emoluments)\b|\bcctc\b|last.?drawn/i;
const EXPECTED_PAY = /expect|\bectc\b|desired|expectation|target|asking|preferred|anticipated|range for (this|the) (role|position)/i;
const currentPay = (t: string): boolean => PAY_WORDS.test(t) && !EXPECTED_PAY.test(t);
export function isSensitiveQuestion(question: string): boolean {
  return SENSITIVE.test(question ?? "") || currentPay(question ?? "");
}

const STOP = new Set(["the", "a", "an", "and", "or", "of", "to", "for", "in", "on", "at", "is", "are", "be", "you", "your", "we", "our", "us", "do", "does", "did", "what", "which", "how", "please", "this", "that", "with", "have", "has", "will", "would", "can", "could", "if", "any", "about", "from", "as", "by", "it", "its", "here", "there", "many", "much", "my", "me", "i", "enter", "provide", "tell", "give", "kindly", "role", "position", "job", "company"]);

/** Multi-word phrases rewritten before tokenising (order matters: longer first). */
const PHRASES: Array<[RegExp, string]> = [
  [/\be-?mail(\s+address)?\b/g, "email"],
  [/\b(mobile|cell(ular)?|telephone|tel)(\s+(phone|number|no))?\b/g, "phone"],
  [/\bphone\s+(number|no)\b/g, "phone"],
  [/\byears?\s+of\s+(professional\s+|relevant\s+|total\s+|work\s+|industry\s+)?experience\b|\btotal\s+experience\b|\bexperience\s+in\s+years\b|\byoe\b/g, "experience years"],
  [/\bnotice\s+period\b|\bnotice\b/g, "notice"],
  [/\bpost(al)?\s*code\b|\bzip(\s*code)?\b/g, "postcode"],
  [/\blinked\s*-?\s*in(\s+(profile|url))?\b/g, "linkedin"],
  [/\bgit\s*hub(\s+(profile|url))?\b/g, "github"],
  [/\b(salary|compensation|pay|ctc)\s+expectations?\b|\bexpected\s+(annual\s+|yearly\s+)?(salary|compensation|pay|ctc)\b|\bectc\b|\bdesired\s+(salary|pay|compensation)\b/g, "salary expected"],
  [/\bwilling\s+to\s+relocate\b|\brelocation\b|\brelocate\b/g, "relocate"],
  [/\bhear(d)?\s+about\b/g, "heard"],
];

const stem = (w: string) => (w.length > 4 ? w.replace(/(ing|ed|es|s)$/, "") : w);

/** Normalised meaning of a question: case, punctuation, stop words and common synonyms folded; sorted words. */
export function meaningKey(question: string): string {
  let t = (question ?? "").normalize("NFKC").toLocaleLowerCase().replace(/[’']/g, "").replace(/\*+\s*$/, "");
  for (const [re, to] of PHRASES) t = t.replace(re, ` ${to} `);
  const tokens = t.replace(/[^\p{L}\p{N} ]/gu, " ").split(/\s+/).filter((w) => w && !STOP.has(w));
  return [...new Set(tokens)].sort().join(" ");
}

/** Common application questions asked in many different wordings. Same intent ⇒ the saved answer applies. */
const INTENTS: Array<[string, RegExp]> = [
  ["heard_about", /hear about|heard about|find (this|the|our) (job|role|position|posting|opening|opportunity)|learn(ed)? about (this|the|us)|how did you (find|discover|come across)|\b(referral|application|applicant|candidate|recruitment|hiring|job|lead)\s+source\b|\bsource of (your )?(application|referral|hire|candidate|lead)\b|^\W*source\W*$|where did you (see|find)/i],
  ["notice_period", /notice period|when can you (start|join)|earliest (start|joining)|available to (start|join)|joining (date|time)|availability to start|how soon can you/i],
  ["expected_salary", /expected (annual |yearly )?(salary|compensation|pay|ctc)|\bectc\b|salary expectation|desired (salary|pay|compensation)|compensation expectation|expected ctc/i],
  ["relocate", /relocat/i],
  ["why_company", /why (do you want|are you interested|would you like|this (company|role)|us\b|join)|what (excites|interests|attracts|draws) you|motivat(es|ion) .*(apply|join|role)/i],
  ["cover_letter", /cover letter|letter of motivation|motivation letter/i],
  ["remote", /remote|hybrid|on-?site|work from (home|office)/i],
  ["start_date", /start date|date (you can|available)/i],
];
const intentOf = (q: string) => INTENTS.find(([, re]) => re.test(q))?.[0];

/** Similarity of two questions by meaning, 0..1. */
export function meaningScore(a: string, b: string): number {
  const ka = meaningKey(a);
  const kb = meaningKey(b);
  if (ka && ka === kb) return 1;
  const intent = intentOf(a);
  const byIntent = intent && intent === intentOf(b) ? 0.9 : 0;
  const A = new Set(ka.split(" ").filter((w) => w.length > 1).map(stem));
  const B = new Set(kb.split(" ").filter((w) => w.length > 1).map(stem));
  if (!A.size || !B.size) return byIntent;
  let shared = 0;
  for (const w of A) if (B.has(w)) shared += 1;
  const overlap = (shared / Math.min(A.size, B.size)) * (shared / Math.max(A.size, B.size)) ** 0.25;
  return Math.max(byIntent, overlap);
}

/** Best saved answer for a question by meaning; never for a sensitive question. */
export function findSavedAnswer(answers: SavedAnswer[], question: string, minScore = 0.8): { answer: SavedAnswer; score: number } | undefined {
  if (!question?.trim() || isSensitiveQuestion(question)) return undefined;
  let best: { answer: SavedAnswer; score: number } | undefined;
  for (const answer of answers) {
    if (!answer?.question || isSensitiveQuestion(answer.question)) continue;
    const score = meaningScore(question, answer.question);
    if (score >= minScore && (!best || score > best.score)) best = { answer, score };
  }
  return best;
}

const cleanQuestion = (q: string) => q.replace(/\s*\*\s*$/, "").replace(/\s+/g, " ").trim().slice(0, 200);
const newId = () => (globalThis.crypto?.randomUUID?.() ?? `a-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`);

/**
 * Adds or updates the saved answer for `question` with the user's corrected value. Returns `answers` unchanged
 * when the question is sensitive or the corrected value is empty.
 */
export function recordCorrection(answers: SavedAnswer[], input: { question: string; corrected: string; source: AnswerSource }, now = new Date().toISOString()): SavedAnswer[] {
  const question = cleanQuestion(input.question ?? "");
  const answer = (input.corrected ?? "").trim().slice(0, 4000);
  if (!question || !answer || isSensitiveQuestion(question)) return answers;
  const hit = findSavedAnswer(answers, question, 0.8);
  if (hit) return answers.map((a) => (a.id === hit.answer.id ? { ...a, answer, updatedAt: now } : a));
  return [...answers, { id: newId(), question, answer, updatedAt: now, uses: 0 }];
}

/** Removes the saved answer matching `question` by meaning (the user said it was wrong, no fix given). */
export function markWrong(answers: SavedAnswer[], question: string): SavedAnswer[] {
  const hit = findSavedAnswer(answers, question, 0.8);
  return hit ? answers.filter((a) => a.id !== hit.answer.id) : answers;
}
