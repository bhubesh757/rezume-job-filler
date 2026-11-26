// Question synonyms and sensitive phrases from the rules data (#21: Keka / Darwinbox / Indian portal wording).
// Pure and import-free: pass the rules in force (activeRules() in the page engine). Phrases are plain words, never
// regular expressions, and are matched on whole words of the normalised question.
import type { RulesData } from "./validate";

/** Lowercase words of letters/digits separated by single spaces ("Notice Period (in days)*" → "notice period in days"). */
export function normalizeQuestion(question: string): string {
  return (question ?? "")
    .normalize("NFKC")
    .toLocaleLowerCase()
    .replace(/[’']/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

const contains = (haystack: string, phrase: string) => ` ${haystack} `.includes(` ${phrase} `);

/**
 * The meaning key (e.g. "notice_period", "current_ctc", "total_experience_months") whose phrase occurs in the
 * question; the longest matching phrase wins, so "Total experience (months)" is months, not years.
 */
export function questionIntent(question: string, rules: Pick<RulesData, "questionSynonyms">): string | undefined {
  const q = normalizeQuestion(question);
  if (!q) return undefined;
  let best: { key: string; length: number } | undefined;
  for (const [key, phrases] of Object.entries(rules.questionSynonyms)) {
    for (const phrase of phrases) {
      if (phrase.length > (best?.length ?? 0) && contains(q, phrase)) best = { key, length: phrase.length };
    }
  }
  return best?.key;
}

/**
 * True when the question matches a sensitive phrase (government / tax ids, bank details…). "=pan" matches only a
 * question that is exactly "PAN". Such questions are never filled, saved or suggested.
 */
export function isRuleSensitive(question: string, rules: Pick<RulesData, "sensitiveQuestions">): boolean {
  const q = normalizeQuestion(question);
  if (!q) return false;
  return (rules.sensitiveQuestions ?? []).some((p) => (p.startsWith("=") ? q === p.slice(1) : contains(q, p)));
}
