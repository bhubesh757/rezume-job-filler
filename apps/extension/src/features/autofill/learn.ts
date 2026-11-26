// Silent learning (#9): values the USER typed into fields the extension did not fill (RJF_USER_VALUES) become saved
// answers, so the next form gets them. Pure: no storage, no chrome.*. Never learns sensitive questions, empty values,
// or anything that looks like a one-time code, password, government/bank ID or token. Undo with forgetLearned().
import type { UserValue } from "../journey/contracts";
import type { SavedAnswer } from "./chrome-api";
import { findSavedAnswer, isSensitiveQuestion, meaningKey, recordCorrection } from "./corrections";

/** chrome.storage key for hosts where the user turned learning off ("don't learn here"). */
export const NO_LEARN_HOSTS_KEY = "rezume.learn.offHosts.v1";

export type SkipReason = "learning_off_here" | "no_question" | "sensitive" | "empty" | "looks_secret" | "too_long" | "duplicate" | "unchanged";
export interface LearnResult {
  answers: SavedAnswer[];
  /** Answers added or changed, as now stored. `previous` is the old value of a changed answer (for undo). */
  saved: Array<SavedAnswer & { previous?: SavedAnswer }>;
  skipped: Array<{ question: string; reason: SkipReason }>;
}
export interface LearnOptions {
  /** Hostname of the form's page; with `offHosts`, learning is skipped there (subdomains included). */
  host?: string;
  offHosts?: string[];
}

export const MAX_LEARNED_CHARS = 2000;

/** Questions where a plain number is a normal answer (CTC, notice days, years, PIN/ZIP code). */
const NUMERIC_OK = /salary|ctc|lpa|lakh|compensation|pay\b|stipend|rate|budget|amount|experience|years?|months?|notice|days?|weeks?|zip|postal|post ?code|pin ?code|pincode|age of|hours|count|number of|how many|percentage|cgpa|gpa|score|marks|grade|graduation|batch|passing/i;

/** True for values that look like secrets or identifiers: OTPs, passwords, PAN/Aadhaar/passport/SSN, card/bank numbers, tokens. */
export function looksSecret(value: string, question = ""): boolean {
  const v = (value ?? "").trim();
  if (!v) return false;
  const compact = v.replace(/[\s-]/g, "");
  if (/^\d{4,8}$/.test(v) && !NUMERIC_OK.test(question)) return true;                  // one-time code
  if (/^\d{12,19}$/.test(compact)) return true;                                          // Aadhaar, card, account number
  if (/^\d{3}-\d{2}-\d{4}$/.test(v)) return true;                                        // US SSN
  if (/^[A-Z]{5}\d{4}[A-Z]$/i.test(compact)) return true;                                // Indian PAN
  if (/^[A-Z]\d{7}$/i.test(compact)) return true;                                        // Indian passport
  if (/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(compact)) return true;                        // IBAN
  if (/^[A-Z]{4}0[A-Z0-9]{6}$/.test(compact)) return true;                                // IFSC
  if (/^(?:sk|pk|ghp|gho|xox[abp]|AKIA|AIza|ya29)[-_A-Za-z0-9]{8,}$/.test(v)) return true; // API keys / tokens
  if (/^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\./.test(v)) return true;                        // JWT
  if (!/\s/.test(v) && v.length >= 8 && v.length <= 128 && !/^https?:\/\//i.test(v) && !/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(v)) {
    const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((re) => re.test(v)).length;
    if (classes >= 3 && /\d/.test(v)) return true;                                        // password-like single token
    if (v.length >= 20 && /^[A-Za-z0-9_\-+/=]+$/.test(v) && /\d/.test(v) && /[A-Za-z]/.test(v)) return true; // random token
  }
  return false;
}

/** Learning is off for `host` when it, or a parent domain, is in `offHosts`. */
export function learningOffFor(host: string | undefined, offHosts: string[] | undefined): boolean {
  const h = (host ?? "").toLowerCase().replace(/\.$/, "");
  if (!h || !offHosts?.length) return false;
  return offHosts.some((raw) => {
    const off = (raw ?? "").toLowerCase().trim().replace(/^\*\./, "").replace(/\.$/, "");
    return Boolean(off) && (h === off || h.endsWith(`.${off}`));
  });
}

/** Pure: adds or removes `host` from the "don't learn here" list (kept sorted, no duplicates). */
export function setLearningOff(offHosts: string[], host: string, off: boolean): string[] {
  const h = (host ?? "").toLowerCase().trim();
  const rest = (offHosts ?? []).filter((x) => x.toLowerCase() !== h);
  return (off && h ? [...rest, h] : rest).sort();
}

const cleanQuestion = (q: string) => (q ?? "").replace(/\s*\*\s*$/, "").replace(/\s+/g, " ").trim();

/**
 * Saves the user's own typed/chosen values as saved answers. Returns the new list, what was saved (with the previous
 * value of any changed answer) and what was skipped with a reason. The input list is never mutated.
 */
export function learnFromUserValues(answers: SavedAnswer[], values: UserValue[], now: Date | string = new Date(), options: LearnOptions = {}): LearnResult {
  const at = typeof now === "string" ? now : now.toISOString();
  const skipped: LearnResult["skipped"] = [];
  const saved: LearnResult["saved"] = [];
  if (learningOffFor(options.host, options.offHosts)) {
    return { answers, saved, skipped: (values ?? []).map((v) => ({ question: cleanQuestion(v?.question ?? ""), reason: "learning_off_here" as const })) };
  }
  let next = answers;
  const seen = new Set<string>();
  for (const item of values ?? []) {
    const question = cleanQuestion(item?.question ?? "");
    const value = (item?.value ?? "").trim();
    if (!question || !meaningKey(question)) { skipped.push({ question, reason: "no_question" }); continue; }
    if (isSensitiveQuestion(question)) { skipped.push({ question, reason: "sensitive" }); continue; }
    if (!value) { skipped.push({ question, reason: "empty" }); continue; }
    if (looksSecret(value, question)) { skipped.push({ question, reason: "looks_secret" }); continue; }
    if (value.length > MAX_LEARNED_CHARS) { skipped.push({ question, reason: "too_long" }); continue; }
    const key = meaningKey(question);
    if (seen.has(key)) { skipped.push({ question, reason: "duplicate" }); continue; }
    seen.add(key);
    const existing = findSavedAnswer(next, question, 0.8)?.answer;
    if (existing && existing.answer.trim() === value) { skipped.push({ question, reason: "unchanged" }); continue; }
    const updated = recordCorrection(next, { question, corrected: value, source: "answer" }, at);
    if (updated === next) { skipped.push({ question, reason: "sensitive" }); continue; }
    next = updated;
    const stored = existing ? next.find((a) => a.id === existing.id) : next[next.length - 1];
    if (stored) {
      const prior = saved.findIndex((s) => s.id === stored.id);
      const entry = existing ? { ...stored, previous: existing } : { ...stored };
      if (prior >= 0) saved[prior] = { ...entry, previous: saved[prior].previous }; else saved.push(entry);
    }
  }
  return { answers: next, saved, skipped };
}

/**
 * Undo for learning: removes the answers with these ids. When `restore` (the `saved` list from learnFromUserValues)
 * holds a previous value for an id, that answer is put back as it was instead of being removed.
 */
export function forgetLearned(answers: SavedAnswer[], ids: string[], restore: Array<{ id: string; previous?: SavedAnswer }> = []): SavedAnswer[] {
  const drop = new Set(ids ?? []);
  if (!drop.size) return answers;
  const previous = new Map(restore.filter((r) => r.previous && drop.has(r.id)).map((r) => [r.id, r.previous!]));
  return answers.flatMap((a) => (!drop.has(a.id) ? [a] : previous.has(a.id) ? [previous.get(a.id)!] : []));
}
