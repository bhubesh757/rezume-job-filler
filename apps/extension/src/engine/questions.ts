// Question safety classes for Autopilot. Pure: no DOM, no chrome.*; imported by the page engine (content.ts) only.
// Decides how a question may be answered:
//   secret      – never read back, never written (passwords, one-time codes, payment, government ids, CAPTCHA)
//   sensitive   – eligibility / legal / salary-history / age: a saved answer only, never guessed
//   eeo         – voluntary demographic questions: a saved answer, or the "decline" option when the user chose that
//   declaration – "I certify / I agree / I consent" statements: only with a matching standing consent
//   marketing   – job alerts, talent community, newsletters: left alone unless the user opted in
//   normal      – everything else
import type { DeclarationKind, QuestionClass } from "../features/bot/contracts";

export interface QuestionVerdict { qclass: QuestionClass; declaration?: DeclarationKind }

const SECRET = /password|passwd|passcode|pass phrase|\botp\b|one.?time.?(code|password|passcode|pin|token)|verification.?(code|pin|token)|verify.?code|confirmation.?code|auth(entication|orization)?.?code|access.?code|security.?(code|pin|question|answer)|\b2fa\b|\bmfa\b|two.?(factor|step)|multi.?factor|\bpin\b(?!\s*-?code)|pin.?number|sms.?code|\btotp\b|\bssn\b|social.?security|national.?(id|identity|identification|insurance)|aadhaa?r|\bpan\b.?(card|number|no\b|num\b|#|details|id\b)|^\W*pan\W*$|permanent account number|\buan\b|universal account number|\b(pf|epf|provident fund)\b.?(account|number|no\b)|\besic\b|\bifsc\b|passport|government.?(issued.?)?id|driver'?s?.?licen[cs]e.?(number|no)|tax.?(id|identification|file.?number)|credit.?card|debit.?card|card.?(number|holder)|\bcvv\b|\bcvc\b|payment|bank.?(account|details|name)|account.?number|routing.?number|sort.?code|\biban\b|swift.?(code|bic)|captcha|recaptcha|hcaptcha|turnstile/i;

const SENSITIVE = /work.?(permit|authori[sz]ation|eligibility)|authori[sz]ed to work|legally (authori[sz]ed|eligible|entitled|permitted)|eligib(le|ility) to (work|be employed)|right to work|permission to work|\bvisa\b|sponsor(ship)?|immigration|citizenship|citizen of|nationality|criminal|convict|felony|misdemeanou?r|pending charges|background.?(check|screen)|drug (test|screen)|salary.?history|(current|present|previous|past|last|prior).?((base|annual|fixed|gross|total|monthly|yearly)\s+)?(salary|compensation|ctc|pay|wage|package)|\bcctc\b|last drawn|date.?of.?birth|birth.?date|\bdob\b|\bage\b|how old|over (the age of )?18|at least 18|18 years|under 18|marital|security clearance|clearance level|non.?compete|non.?solicit|restrictive covenant|have you (ever )?been (terminated|dismissed|fired|discharged)|relatives? (who )?(are )?(employed|working)|related to (any|an) (current )?employee/i;

const EEO = /\brace\b|racial|ethnic|hispanic|latin[oax]|gender|\bsex\b|pronoun|sexual.?orientation|transgender|\blgbt|disabilit|veteran|military.?(status|service|spouse)|armed forces|religio|demographic|self.?identif|voluntary (self|disclosure|information)|equal (employment )?opportunit|\beeo(c)?\b|\bcaste\b|first.?generation/i;

const DECLARATION = /\bi (hereby |have read and |fully )?(agree|accept|acknowledge|certify|confirm|consent|understand|attest|declare|authori[sz]e|affirm)|agree to|terms.?(and|&|of).?(conditions|use|service)|privacy.?(policy|notice|statement)|\bconsent\b|read and (understood|accept)|by (checking|ticking|selecting|submitting)|true,? (accurate|correct|and complete)|(accurate|correct) and complete|information (provided |given )?(is|was) (true|accurate|correct)|\battest|declaration|\bgdpr\b|data protection|(retain|store|process(ing)?|use) (of )?my (personal )?(data|information|details)|personal data/i;

const MARKETING = /job alerts?|talent (community|network|pool|pipeline)|newsletter|marketing|(email|text|sms|whatsapp) (me|updates|notifications|alerts)|(future|other) (job )?(opportunities|openings|roles|positions|vacancies)|keep me (informed|updated|posted)|stay (connected|in touch)|subscribe|receive (communications|updates|news|information|offers) (about|from|on)|similar (jobs|roles|positions)|promotional/i;

const TRUTH = /true|accurate|correct|complete|certify|attest|declare|affirm|falsif|misrepresent|omission/i;
const DEMOGRAPHIC_CONSENT = /demographic|self.?identif|voluntary|\beeo|diversity|ethnic|gender|disabilit|veteran/i;
const DATA = /data|privacy|gdpr|personal information|process|retain|store|terms|policy|notice/i;

const TYPED = new Set(["text", "textarea", "email", "tel", "url", "number", "date"]);
const squash = (s: string) => (s ?? "").normalize("NFKC").replace(/[’‘]/g, "'").replace(/\s+/g, " ").trim();

function declarationKind(text: string): DeclarationKind {
  if (MARKETING.test(text)) return "marketing";
  if (DEMOGRAPHIC_CONSENT.test(text)) return "demographicProcessing";
  if (TRUTH.test(text)) return "truthfulness";
  if (DATA.test(text)) return "dataProcessing";
  return "other";
}

/**
 * Classifies a question by its text (label / question / name signals) and field kind
 * ("text", "textarea", "select", "radio", "checkbox", "combobox", "date"…). `declaration` is set for checkboxes
 * (and yes/no statements) that are declarations or marketing opt-ins.
 */
/** Pay questions other than an expected/desired figure ("CTC", "Total CTC", "Salary (current)", "Last drawn"): on
 * Indian forms a bare "CTC" means current CTC. Never filled from profile, never learned. */
const PAY_WORDS = /\b(ctc|salary|salaries|compensation|package|remuneration|emoluments)\b|\bcctc\b|last.?drawn/i;
const EXPECTED_PAY = /expect|\bectc\b|desired|expectation|target|asking|preferred|anticipated|range for (this|the) (role|position)/i;
const currentPay = (t: string): boolean => PAY_WORDS.test(t) && !EXPECTED_PAY.test(t);
export function classifyQuestion(text: string, kind = "text"): QuestionVerdict {
  const t = squash(text);
  if (!t) return { qclass: "normal" };
  if (SECRET.test(t)) return { qclass: "secret" };
  if (SENSITIVE.test(t) || currentPay(t)) return { qclass: "sensitive" };
  const box = kind === "checkbox";
  if (box && MARKETING.test(t)) return { qclass: "marketing", declaration: "marketing" };
  if (DECLARATION.test(t)) {
    // An opt-in phrased as consent ("I agree to receive job alerts") is marketing, not a declaration.
    if (MARKETING.test(t)) return { qclass: "marketing", declaration: "marketing" };
    return { qclass: "declaration", declaration: declarationKind(t) };
  }
  if (EEO.test(t)) return { qclass: "eeo" };
  // Typed fields ("Newsletter email") are answers, not opt-ins: only a choice can be a marketing opt-in.
  if (MARKETING.test(t) && !TYPED.has(kind)) return { qclass: "marketing", ...(box ? { declaration: "marketing" as const } : {}) };
  return { qclass: "normal" };
}

// ---------- "decline to answer" options for voluntary questions ----------

const DECLINE = /\bdecline|prefer not|(do not|don't|dont) (wish|want|care) to|choose not to|rather not|not (to )?(disclose|say|answer|specify|identify|provide|share)|wish not to|no answer|undisclosed|not declared|i (do not|don't) know|withhold/i;

export function isDeclineOption(text: string): boolean {
  const t = squash(text);
  return t.length > 0 && t.length <= 120 && DECLINE.test(t) && !/^i don't know$/i.test(t);
}

/** Index of the option that declines to answer, or undefined when the question offers none. */
export function pickDeclineOption(options: string[]): number | undefined {
  const hits = options.map((o, i) => ({ o: squash(o), i })).filter(({ o }) => isDeclineOption(o));
  if (!hits.length) return undefined;
  // Prefer an explicit "decline / prefer not to" wording over "I don't know".
  const strong = hits.find(({ o }) => /decline|prefer not|wish|choose not|rather not|disclose|identify/i.test(o));
  return (strong ?? hits[0]).i;
}
