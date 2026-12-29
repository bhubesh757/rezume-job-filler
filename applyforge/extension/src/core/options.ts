// Picking the right choice from a list of option texts: exact, normalized, yes/no, numeric ranges (days, years, LPA), containment.
import { normalize } from "./dom";

export type Unit = "days" | "years" | "lpa";

const YES = /^(yes|y|true|i am|i do|i will|i have|i agree|agree|willing|open to|authori[sz]ed)\b/i;
const NO = /^(no|n|false|i am not|i do not|i don.?t|i will not|not willing|not authori[sz]ed)\b/i;

export function truthy(value: string | boolean): boolean | undefined {
  if (typeof value === "boolean") return value;
  const v = normalize(value);
  if (YES.test(v) || v === "1" || v === "checked" || v === "on") return true;
  if (NO.test(v) || v === "0") return false;
  return undefined;
}

/** [min, max] the option covers, in `unit` (days for notice periods). */
export function rangeOf(option: string, unit: Unit): [number, number] | undefined {
  const t = normalize(option).replace(/,/g, "");
  if (unit === "days" && /immediate|currently serving|already serving|(?<!\d)0 days|no notice|serving notice/.test(t) && !/\d+\s*(day|week|month)/.test(t.replace(/(?<!\d)0 days/, ""))) return [0, 0];
  const factor = (u: string | undefined) => (unit !== "days" ? (u && /month/.test(u) && unit === "years" ? 1 / 12 : 1) : !u || /day/.test(u) ? 1 : /week/.test(u) ? 7 : /month/.test(u) ? 30 : /year/.test(u) ? 365 : 1);
  const num = "(\\d+(?:\\.\\d+)?)";
  const unitRe = "\\s*(days?|weeks?|months?|years?|yrs?|lpa|lakhs?|l)?";
  let m = t.match(new RegExp(`${num}\\s*(?:-|to|–)\\s*${num}${unitRe}`));
  if (m) { const f = factor(m[3]); return [Number(m[1]) * f, Number(m[2]) * f]; }
  m = t.match(new RegExp(`(?:less than|under|below|up to|upto|within|max(?:imum)?)\\s*${num}${unitRe}`)) ?? t.match(new RegExp(`${num}${unitRe}\\s*(?:or less|or below|or under)`));
  if (m) { const f = factor(m[2]); return [0, Number(m[1]) * f]; }
  m = t.match(new RegExp(`(?:more than|over|above|greater than|at least|beyond)\\s*${num}${unitRe}`)) ?? t.match(new RegExp(`${num}${unitRe}\\s*(?:\\+|or more|and above|plus)`)) ?? t.match(new RegExp(`${num}\\s*\\+`));
  if (m) { const f = factor(m[2]); return [Number(m[1]) * f, Number.POSITIVE_INFINITY]; }
  m = t.match(new RegExp(`^${num}${unitRe}$`)) ?? t.match(new RegExp(`${num}${unitRe}`));
  if (m) { const f = factor(m[2]); const v = Number(m[1]) * f; return [v, v]; }
  return undefined;
}

export interface OptionPick { index: number; text: string; exact: boolean }

/** Best option for a value. Numeric keys use ranges; booleans use yes/no; otherwise normalized equality, then containment. */
export function closestOption(options: readonly string[], value: string | number | boolean, unit?: Unit): OptionPick | undefined {
  if (!options.length) return undefined;
  const raw = String(value);
  const want = normalize(raw);
  const exact = options.findIndex((o) => normalize(o) === want);
  if (exact >= 0) return { index: exact, text: options[exact], exact: true };

  if (typeof value === "boolean" || truthy(raw) !== undefined) {
    const t = typeof value === "boolean" ? value : truthy(raw)!;
    const i = options.findIndex((o) => truthy(o) === t);
    if (i >= 0) return { index: i, text: options[i], exact: false };
  }

  const n = typeof value === "number" ? value : Number(raw.replace(/[^\d.]/g, ""));
  if (unit && raw.trim() !== "" && Number.isFinite(n)) {
    let best: { i: number; d: number } | undefined;
    options.forEach((o, i) => {
      const r = rangeOf(o, unit);
      if (!r) return;
      const d = n < r[0] ? r[0] - n : n > r[1] ? n - r[1] : 0;
      if (!best || d < best.d) best = { i, d };
    });
    if (best) return { index: best.i, text: options[best.i], exact: best.d === 0 };
  }

  if (want.length >= 2) {
    const starts = options.findIndex((o) => normalize(o).startsWith(want));
    if (starts >= 0) return { index: starts, text: options[starts], exact: false };
    const contains = options.filter((o) => normalize(o).includes(want));
    if (contains.length === 1) { const i = options.indexOf(contains[0]); return { index: i, text: options[i], exact: false }; }
    const within = options.findIndex((o) => normalize(o).length >= 3 && want.includes(normalize(o)));
    if (within >= 0) return { index: within, text: options[within], exact: false };
    // Word overlap ("Bengaluru, India" vs "Bengaluru / Bangalore"): the single option sharing the most words.
    const words = want.split(" ").filter((w) => w.length >= 3);
    if (words.length) {
      const scores = options.map((o) => { const ow = new Set(normalize(o).split(" ")); return words.reduce((n, w, i) => n + (ow.has(w) ? (i === 0 ? 2 : 1) : 0), 0); });
      const best = Math.max(...scores);
      if (best >= 2 && scores.filter((x) => x === best).length === 1) { const i = scores.indexOf(best); return { index: i, text: options[i], exact: false }; }
      // Fuzzy tokens ("Bengaluru" vs "Bengalooru"): same scoring, a word counts when it is >= 80% similar to an option word.
      const fuzzy = options.map((o) => { const ow = normalize(o).split(" ").filter((w) => w.length >= 4); return words.reduce((n, w, i) => n + (w.length >= 5 && ow.some((x) => similarity(w, x) >= 0.8) ? (i === 0 ? 2 : 1) : 0), 0); });
      const top = Math.max(...fuzzy);
      if (top >= 2 && fuzzy.filter((x) => x === top).length === 1) { const i = fuzzy.indexOf(top); return { index: i, text: options[i], exact: false }; }
    }
  }
  const alias = degreeLevel(raw);
  if (alias && normalize(alias) !== want) {
    const hit = options.findIndex((o) => normalize(o).includes(normalize(alias)));
    if (hit >= 0) return { index: hit, text: options[hit], exact: false };
  }
  return undefined;
}

export function unitFor(key: string): Unit | undefined {
  return key === "notice_period_days" ? "days" : key === "total_experience_years" ? "years" : key === "current_ctc_lpa" || key === "expected_ctc_lpa" ? "lpa" : undefined;
}

/**
 * Search terms for an autocomplete, most specific token first: the city, then fuller strings
 * ("Bengaluru, Karnataka, India" -> "Bengaluru", "Bengaluru, Karnataka", "Bengaluru, Karnataka, India").
 * Suggestors usually match on a prefix of the place name, so the full address alone often shows nothing.
 */
export function searchTerms(value: string): string[] {
  const full = value.trim().replace(/\s+/g, " ");
  const first = full.split(/[,/(|]|\s-\s/)[0].trim();
  const parts = full.split(",").map((s) => s.trim()).filter(Boolean);
  const fuller = parts.length > 2 ? [parts.slice(0, 2).join(", ")] : [];
  return [...new Set([first, ...fuller, full].filter((t) => t.length >= 2))];
}

/** 1 - (edit distance / longer length). */
export function similarity(a: string, b: string): number {
  if (a === b) return 1;
  if (!a.length || !b.length) return 0;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    const cur = [i];
    for (let j = 1; j <= b.length; j += 1) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return 1 - prev[b.length] / Math.max(a.length, b.length);
}

/** Indian / common degree abbreviations to the level word most dropdowns use ("B.Tech" -> "Bachelor"). */
export function degreeLevel(value: string): string | undefined {
  const v = value.toLowerCase().replace(/[.\s]/g, "");
  if (/^(btech|be|bsc|bca|bcom|ba|bba|bachelor|bs|barch|bpharm)/.test(v)) return "Bachelor";
  if (/^(mtech|me|msc|mca|mcom|ma|mba|master|ms|mphil)/.test(v)) return "Master";
  if (/^(phd|doctor|dphil)/.test(v)) return "Doctor";
  if (/^diploma/.test(v)) return "Diploma";
  return undefined;
}
