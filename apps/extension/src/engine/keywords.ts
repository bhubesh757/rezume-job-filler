// Page engine — finding job-description terms in text (pure: no DOM). Used by RJF_HIGHLIGHT_KEYWORDS (#2).
// Matches are whole-word and case-insensitive, and terms made of symbols work: "C++" is not found inside "C",
// "C" is not found inside "C++" or "C#", "Java" is not found inside "JavaScript", "Node.js" ends a sentence fine.

export type KeywordGroup = "matched" | "missing";
export interface KeywordTerm { term: string; group: KeywordGroup }
export interface KeywordHit { start: number; end: number; group: KeywordGroup; term: string }

export const MAX_TERMS = 80;
export const MAX_TERM_LENGTH = 60;

const squash = (s: string) => s.replace(/[\s ]+/g, " ").trim();
const key = (s: string) => squash(s).toLocaleLowerCase().replace(/[\s-]+/g, " ");

/** Trimmed, de-duplicated (case-insensitively) string terms, in the order given; junk and over-long terms dropped. */
export function cleanTerms(raw: unknown, max = MAX_TERMS): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const term = squash(item);
    if (!term || term.length > MAX_TERM_LENGTH || !/[\p{L}\p{N}]/u.test(term)) continue;
    const k = key(term);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(term);
    if (out.length >= max) break;
  }
  return out;
}

/** Both lists as one; a term in both counts as matched. Longest first, so "machine learning" wins over "learning". */
export function prepareTerms(matched: unknown, missing: unknown): KeywordTerm[] {
  const m = cleanTerms(matched);
  const mk = new Set(m.map(key));
  const terms: KeywordTerm[] = [
    ...m.map((term) => ({ term, group: "matched" as const })),
    ...cleanTerms(missing).filter((t) => !mk.has(key(t))).map((term) => ({ term, group: "missing" as const })),
  ];
  return terms.sort((a, b) => b.term.length - a.term.length);
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
const WORDISH = /[\p{L}\p{N}_]/u;

/** Regex source for one term: spaces and hyphens inside it match any run of spaces or hyphens. */
export function termPattern(term: string): string {
  const body = squash(term).split(/[\s-]+/).map(escape).join("[\\s\\u00a0-]+");
  // After a term that ends in a letter/digit, "+" and "#" also continue the word ("C" must not match "C++" / "C#").
  const tail = WORDISH.test(term.slice(-1)) ? "(?![\\p{L}\\p{N}_+#])" : "(?![\\p{L}\\p{N}_])";
  const head = WORDISH.test(term[0] ?? "") ? "(?<![\\p{L}\\p{N}_])" : "(?<![\\p{L}\\p{N}_.])";
  return `${head}${body}${tail}`;
}

export function keywordRegex(terms: KeywordTerm[]): RegExp | undefined {
  if (!terms.length) return undefined;
  return new RegExp(terms.map((t) => `(?:${termPattern(t.term)})`).join("|"), "giu");
}

/** Non-overlapping hits of the terms in `text`, left to right (longest term first at the same spot). */
export function findKeywordHits(text: string, terms: KeywordTerm[], re = keywordRegex(terms)): KeywordHit[] {
  if (!re || !text) return [];
  const groups = new Map(terms.map((t) => [key(t.term), t]));
  const hits: KeywordHit[] = [];
  re.lastIndex = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (!m[0]) { re.lastIndex += 1; continue; }
    const t = groups.get(key(m[0]));
    if (t) hits.push({ start: m.index, end: m.index + m[0].length, group: t.group, term: t.term });
  }
  return hits;
}

/** Hit counts per group (what RJF_HIGHLIGHT_KEYWORDS reports). */
export function countHits(hits: KeywordHit[]): { matchedHits: number; missingHits: number } {
  let matchedHits = 0; let missingHits = 0;
  for (const h of hits) if (h.group === "matched") matchedHits += 1; else missingHits += 1;
  return { matchedHits, missingHits };
}
