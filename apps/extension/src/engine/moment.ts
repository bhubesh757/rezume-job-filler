// Page moment classification for Autopilot: what does this page want from us? Pure; the page engine collects
// the features (visible text, controls, counts) and this decides. No DOM access here, so it is unit-testable.
import type { PageMoment } from "../features/bot/contracts";

export interface PageFeatures {
  url: string;
  title: string;
  /** Visible headings (h1–h3, role=heading, legend), in page order. */
  headings: string[];
  /** Visible body text, squashed (first few thousand characters are enough). */
  text: string;
  /** Visible, enabled fill-in controls (text-like inputs, selects, textareas, radio groups, checkboxes, custom dropdowns), excluding passwords and search boxes. */
  inputs: number;
  /** Of those, how many are text-like (typed) fields. */
  textInputs: number;
  passwordInputs: number;
  /** A password field labelled confirm / verify / re-enter / repeat. */
  confirmPassword: boolean;
  /** One-time-code inputs (autocomplete=one-time-code, labelled code/OTP, or a row of single-character boxes). */
  otpInputs: number;
  /** A visible CAPTCHA / bot challenge (not just an invisible-CAPTCHA badge). */
  captcha: boolean;
  /** Visible, enabled button / link-button texts. */
  buttons: string[];
  /** Controls that open an application from a posting ("Apply now"). */
  applyEntries: string[];
  /** Apply doors the engine never presses ("1-Click Apply", "Apply with Indeed"): still a posting. */
  riskyApplyEntries?: string[];
  /** Submit-like controls (classifyNavButton === "submit", minus one-click/profile-sharing apply doors). */
  submitLabels: string[];
  /** Next/Continue controls. */
  nextLabels: string[];
  /** mailto: links on the page. */
  mailtoLinks: number;
  fileInputs: number;
}

export interface MomentVerdict { moment: PageMoment; confidence: "high" | "medium" | "low"; signals: string[] }

const squash = (s: string) => (s ?? "").normalize("NFKC").replace(/[’‘]/g, "'").replace(/\s+/g, " ").trim();
const lower = (s: string) => squash(s).toLowerCase();

export const CONFIRMATION_TEXT = /thank(s| you) for (applying|your (application|submission)|submitting)|application (has been |was |is )?(successfully )?(received|submitted|sent|complete(d)?)|we('ve| have) (successfully )?received your application|successfully (applied|submitted)|your application (is|has been) (in|on its way|submitted|received)|application submitted|you('ve| have) (successfully )?applied|submission (was )?successful|your application\b[^.!?]{0,80}\b(has been|was|is) (successfully )?(received|submitted|sent)|we (have )?received your application/i;
export const CONFIRMATION_URL = /(thank-?you|thanks|confirmation|application-?(submitted|complete|received|success)|apply-?success|\/success(\/|$|\?)|submitted(\/|$|\?))/i;
const CLOSED_TEXT = /no longer (accepting|available|open|active)|(job|position|posting|role|requisition|vacancy) (has been |is |was )?(closed|filled|expired|removed)|(posting|job|listing) (has )?expired|this (job|position|role|opening) (is|has been) (no longer|closed|filled)|applications? (are |is )?(now )?closed|not accepting applications|the page you (are looking for|requested) (does not|doesn't) exist|job not found/i;
const EMAIL_APPLY = /(apply|applications?) (by|via) e-?mail|e-?mail (your|a|the) (cv|resume|résumé|application)|send (your|a|the) (cv|resume|résumé|application)( and [\w ]+)? to|forward your (cv|resume)/i;
const SIGN_IN_WORDS = /^(sign ?in|log ?in|login|sign in with [\w ]+|continue with (google|microsoft|apple|linkedin|email)|log in with [\w ]+)$/i;
const CREATE_WORDS = /^(create (an |your )?account|sign ?up|register|create account and continue)$/i;
const SIGN_IN_HEADING = /\b(sign ?in|log ?in|welcome back)\b/i;
const CREATE_HEADING = /\b(create (an |your )?account|sign ?up|register|new (user|candidate) account)\b/i;
const VERIFY_TEXT = /(verification|security|one.?time|confirmation|access|6.?digit|sms) code|enter (the )?code|code (we|that was) sent|verify (your )?(email|phone|identity|account)|check your (email|inbox|phone)/i;
const CHOOSER_MANUAL = /^(apply manually|apply without (a )?(resume|résumé|cv)|fill (in|out) (the )?(form|application) manually|start (a )?new application|manually apply)$/i;
const CHOOSER_OTHER = /^(autofill with (resume|résumé|cv)|upload (resume|résumé|cv)( to autofill)?|use my last application|apply with (linkedin|indeed|seek|google|resume|résumé|cv)|import (from|resume|profile)[\w ]*|use (my )?(profile|resume|résumé))$/i;
const REVIEW_HEADING = /\b(review( and submit| your application| application| my application)?|summary|confirm (your )?(details|application)|verify (your )?information|almost done)\b/i;
const CHALLENGE_TEXT = /(verify|confirm) (that )?you are (a )?human|checking (if the site connection is secure|your browser)|are you a robot|complete the security check|press (&|and) hold|unusual traffic/i;

export interface StepInfo { index: number; total?: number; title?: string }

/** "Step 2 of 5", "Page 2/5", "2 of 5", "(2/5)": the wizard position, if the page shows one. */
export function parseStep(text: string, headings: string[] = []): StepInfo | undefined {
  const t = squash(text);
  const m = t.match(/\b(?:step|page|section)\s*(\d{1,2})\s*(?:of|\/)\s*(\d{1,2})\b/i)
    ?? t.match(/\bcurrent step\s*(\d{1,2})\s*of\s*(\d{1,2})\b/i)
    ?? t.match(/(?:^|[\s(])(\d{1,2})\s+of\s+(\d{1,2})(?=\s*[)\-–:|]|\s+(?:steps?|pages?)\b)/i);
  if (!m) return undefined;
  const index = Number(m[1]);
  const total = Number(m[2]);
  if (!index || !total || index > total || total > 30) return undefined;
  const title = headings.map(squash).find((h) => h && h.length <= 80 && !/^\s*(step|page)\s*\d/i.test(h));
  return { index, total, ...(title ? { title } : {}) };
}

export function looksConfirmed(url: string, text: string): string | undefined {
  const t = squash(text).slice(0, 20000);
  const hit = t.match(CONFIRMATION_TEXT);
  if (hit) return `text: ${hit[0].slice(0, 60)}`;
  let path = "";
  try { const u = new URL(url); path = `${u.pathname}${u.search}${u.hash}`; } catch { path = url; }
  if (CONFIRMATION_URL.test(path)) return `url: ${path.slice(0, 60)}`;
  return undefined;
}

/** Decides the page moment from collected features. Order matters: blockers first, then the most specific. */
export function classifyMoment(f: PageFeatures): MomentVerdict {
  const signals: string[] = [];
  const say = (moment: PageMoment, confidence: MomentVerdict["confidence"]): MomentVerdict => ({ moment, confidence, signals: signals.slice(0, 12) });
  const text = squash(f.text);
  const headings = f.headings.map(squash).filter(Boolean);
  const headingText = headings.join(" | ");
  const buttons = f.buttons.map(squash).filter(Boolean);
  const fillable = f.inputs;

  if (f.captcha) { signals.push("visible challenge"); return say("captcha", "high"); }
  if (fillable === 0 && f.passwordInputs === 0 && (CHALLENGE_TEXT.test(text.slice(0, 3000)) || /^just a moment/i.test(squash(f.title)))) {
    signals.push("bot-check text");
    return say("captcha", "medium");
  }

  const confirmed = looksConfirmed(f.url, `${headingText} ${text}`)
    ?? (!f.applyEntries.length && !f.submitLabels.length && !f.nextLabels.length && /thank(s| you) for your interest/i.test(`${headingText} ${text.slice(0, 3000)}`) ? "text: thank you for your interest" : undefined);
  if (confirmed && fillable <= 2 && f.passwordInputs === 0 && !(f.applyEntries.length && confirmed.startsWith("url"))) {
    signals.push(`confirmation ${confirmed}`);
    return say("confirmation", confirmed.startsWith("text") ? "high" : "medium");
  }

  if (f.otpInputs > 0 && f.passwordInputs === 0) {
    signals.push(`${f.otpInputs} code input(s)`);
    if (VERIFY_TEXT.test(`${headingText} ${text.slice(0, 4000)}`)) signals.push("verification text");
    return say("verification", "high");
  }

  if (f.passwordInputs > 0) {
    signals.push(`${f.passwordInputs} password input(s)`);
    if (f.confirmPassword) signals.push("confirm password");
    const createButton = buttons.find((b) => CREATE_WORDS.test(b));
    const signInButton = buttons.find((b) => SIGN_IN_WORDS.test(b));
    const create = f.confirmPassword || f.passwordInputs >= 2 || (CREATE_HEADING.test(headingText) && !SIGN_IN_HEADING.test(headingText))
      || (Boolean(createButton) && !signInButton && !SIGN_IN_HEADING.test(headingText));
    if (createButton) signals.push(`button: ${createButton}`);
    if (signInButton) signals.push(`button: ${signInButton}`);
    return say(create ? "create_account" : "sign_in", "high");
  }

  const manual = buttons.find((b) => CHOOSER_MANUAL.test(b));
  const otherDoor = buttons.find((b) => CHOOSER_OTHER.test(b));
  if (manual && (otherDoor || fillable === 0)) {
    signals.push(`button: ${manual}`);
    if (otherDoor) signals.push(`button: ${otherDoor}`);
    return say("chooser", otherDoor ? "high" : "medium");
  }

  // SSO-only sign-in walls: no form, sign-in buttons, a sign-in heading.
  const sso = buttons.filter((b) => SIGN_IN_WORDS.test(b));
  if (fillable <= 1 && sso.length && SIGN_IN_HEADING.test(`${headingText} ${f.title}`)) {
    signals.push(`button: ${sso[0]}`);
    return say("sign_in", "medium");
  }

  const submit = f.submitLabels.length > 0;
  const next = f.nextLabels.length > 0;
  if (submit) signals.push(`submit: ${f.submitLabels[0]}`);
  if (next) signals.push(`next: ${f.nextLabels[0]}`);

  if (submit && !next && fillable <= 1 && REVIEW_HEADING.test(`${headingText} ${f.title}`)) {
    signals.push("review heading");
    return say("review", "high");
  }
  if (fillable >= 1 && (submit || next || fillable >= 3 || f.fileInputs > 0)) {
    signals.push(`${fillable} input(s)`);
    return say("form", submit || next ? "high" : "medium");
  }
  if (submit && !next && fillable === 0 && !f.applyEntries.length) {
    signals.push("submit with no inputs");
    return say("review", "medium");
  }

  if (CLOSED_TEXT.test(`${headingText} ${text.slice(0, 6000)}`) && !f.applyEntries.length) {
    signals.push("closed text");
    return say("closed", "high");
  }

  if (f.applyEntries.length) {
    signals.push(`apply: ${f.applyEntries[0]}`);
    return say("posting", "high");
  }

  if (f.riskyApplyEntries?.length && fillable === 0) {
    signals.push(`apply (not pressed automatically): ${f.riskyApplyEntries[0]}`);
    return say("posting", "medium");
  }

  if (f.mailtoLinks > 0 && EMAIL_APPLY.test(text)) {
    signals.push("apply by email");
    return say("email_apply", "medium");
  }
  if (CLOSED_TEXT.test(`${headingText} ${text.slice(0, 6000)}`)) { signals.push("closed text"); return say("closed", "medium"); }
  if (fillable > 0) { signals.push(`${fillable} input(s), no buttons`); return say("form", "low"); }
  return say("unknown", "low");
}
