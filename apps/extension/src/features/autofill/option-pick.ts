// Option picking for dropdowns, used by the page engine (content.ts) at fill time, when a lazy menu's
// options are finally known. Pure functions, unit-tested in option-pick.test.ts.
//
// IMPORTANT: only content.ts (and tests) may import this module. content.js is injected as a classic
// script, so a module shared with the panel bundle would become a separate chunk loaded with `import`
// and break injection. chrome-api.ts keeps its own scan-time matcher for the same reason.

export type ChoiceKey = "country" | "region" | "degree" | "yearsExperience";
export type PickResult = { index: number } | { ambiguous: string[] } | undefined;

export const norm = (s: string) => s.normalize("NFKC").toLocaleLowerCase().replace(/[’']/g, "").replace(/\s+/g, " ").trim();

const COUNTRY_ALIASES: string[][] = [
  ["united states", "united states of america", "usa", "us", "u.s.", "u.s.a.", "america"],
  ["united kingdom", "united kingdom of great britain and northern ireland", "uk", "u.k.", "great britain", "britain"],
  ["india", "bharat", "republic of india"],
  ["united arab emirates", "uae"],
  ["germany", "deutschland"],
  ["netherlands", "the netherlands", "holland", "netherlands (the)"],
  ["south korea", "korea, republic of", "republic of korea"],
];

const US_STATES: Record<string, string> = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut", DE: "Delaware", FL: "Florida", GA: "Georgia",
  HI: "Hawaii", ID: "Idaho", IL: "Illinois", IN: "Indiana", IA: "Iowa", KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland",
  MA: "Massachusetts", MI: "Michigan", MN: "Minnesota", MS: "Mississippi", MO: "Missouri", MT: "Montana", NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey",
  NM: "New Mexico", NY: "New York", NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania", RI: "Rhode Island", SC: "South Carolina",
  SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah", VT: "Vermont", VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming", DC: "District of Columbia",
};

const DEGREE_WORD: Record<string, string> = { doctor: "Doctor", master: "Master", bachelor: "Bachelor", associate: "Associate", "high school": "High School" };

export function degreeLevel(text: string): string | undefined {
  const t = norm(text);
  if (/ph\.?\s?d|doctor|doctorate/.test(t)) return "doctor";
  if (/master|\bm\.?\s?(s|sc|a|tech|e|ca|com|ba)\b|\bmba\b|\bmca\b|\bmsc\b|post ?graduate/.test(t)) return "master";
  if (/bachelor|\bb\.?\s?(s|sc|a|tech|e|ca|com)\b|\bbca\b|\bbsc\b|undergraduate|\bbtech\b/.test(t)) return "bachelor";
  if (/associate/.test(t)) return "associate";
  if (/high school|secondary school|\bged\b/.test(t)) return "high school";
  return undefined;
}

function numericRange(option: string): [number, number] | undefined {
  const t = norm(option);
  if (/less than|under|fewer than|< ?\d/.test(t)) { const n = Number(t.match(/\d+(\.\d+)?/)?.[0]); return Number.isFinite(n) ? [0, n - 0.01] : undefined; }
  let m = t.match(/(\d+)\s*(\+|or more|and above|plus|years? or more)/);
  if (m) return [Number(m[1]), 99];
  m = t.match(/(\d+)\s*(?:-|–|to)\s*(\d+)/);
  if (m) return [Number(m[1]), Number(m[2])];
  m = t.match(/^(\d+)\s*(years?)?$/);
  if (m) return [Number(m[1]), Number(m[1])];
  return undefined;
}

/** The kind of choice a field asks for, from its label, when the panel did not say. Conservative. */
export function inferChoiceKey(label: string): ChoiceKey | undefined {
  const t = norm(label);
  if (/\bcountry\b/.test(t) && !/code|dial|phone|citizen/.test(t)) return "country";
  if (/\b(state|province)\b/.test(t) && !/statement|united states/.test(t)) return "region";
  if (/\bdegree\b|level of education|education level|highest (level of )?education|qualification/.test(t) && !/field|major|subject/.test(t)) return "degree";
  if (/years? of (\w+ )?experience|experience level/.test(t)) return "yearsExperience";
  return undefined;
}

const WORDCHAR = /[\p{L}\p{N}]/u;
/** Leading text that is only a code before the real label: "US - ", "(US) ", "+1 ". A word such as "West " is not. */
const CODE_LEAD = /^(\(?[a-z0-9+]{1,4}\)|[a-z0-9+]{1,4}\s*[-–—:|]|\+?\d{1,4})\s*$/;

/**
 * Partial match that cannot change meaning: `o` starts with `v` at a word boundary ("Austin, TX" for "Austin"),
 * `v` starts with `o` at a word boundary, or `v` follows only a code ("US - United States"). Never "Nigeria" for
 * "Niger", "Female" for "Male", or "West Virginia" / "Equatorial Guinea" for "Virginia" / "Guinea".
 */
export function boundaryMatch(o: string, v: string): boolean {
  if (!o || !v) return false;
  if (o.startsWith(v)) return o.length === v.length || !WORDCHAR.test(o[v.length]);
  if (v.length >= 4 && o.length >= 4 && v.startsWith(o)) return !WORDCHAR.test(v[o.length]);
  const at = v.length >= 3 ? o.indexOf(v) : -1;
  if (at <= 0 || WORDCHAR.test(o[at - 1]) || (at + v.length < o.length && WORDCHAR.test(o[at + v.length]))) return false;
  return CODE_LEAD.test(o.slice(0, at));
}

const countryFamily = (v: string) => COUNTRY_ALIASES.find((names) => names.includes(v));

/**
 * A place written the same way however it is abbreviated: each comma part that is a US state code becomes the
 * state name, each country alias becomes its first name. "Austin, TX, USA" → "austin, texas, united states".
 */
export function canonPlace(text: string): string {
  return norm(text).split(/\s*,\s*/).map((part) => {
    const p = part.replace(/\.$/, "");
    const state = US_STATES[p.toUpperCase()];
    if (state && p.length === 2) return norm(state);
    return countryFamily(p)?.[0] ?? p;
  }).join(", ");
}

/** Text worth typing into a searchable dropdown, most specific first; "" (show everything) last. */
export function searchTerms(value: string, key?: ChoiceKey): string[] {
  const v = value.trim();
  const out = [v];
  if (key === "country") { const family = countryFamily(norm(v)); if (family) out.push(...family.filter((n) => n.length > 3).slice(0, 2)); }
  if (key === "region") { const full = US_STATES[v.toUpperCase()]; if (full) out.push(full); }
  if (key === "degree") { const level = degreeLevel(v); if (level) out.push(DEGREE_WORD[level]); }
  const first = v.split(/[\s,(/]+/)[0];
  if (first && first.length >= 3) out.push(first);
  out.push("");
  return [...new Set(out.map((t) => t.trim()).filter((t, i, all) => t || i === all.length - 1))];
}

/** One unique option text among `hits`, or the ambiguity, or nothing. Repeated identical labels count once (first wins). */
function unique(texts: string[], hits: number[]): PickResult {
  const distinct = [...new Set(hits.map((i) => norm(texts[i])))];
  if (distinct.length === 1) return { index: hits[0] };
  if (distinct.length > 1) return { ambiguous: [...new Set(hits.map((i) => texts[i]))].slice(0, 4) };
  return undefined;
}

/**
 * The option that represents `value`: exact > known equivalence (country/state/degree/years/yes-no) >
 * unique starts-with > unique contains. Ambiguous matches are reported, never guessed.
 * `texts` must already exclude disabled options.
 */
export function pickOption(texts: string[], value: string, key?: ChoiceKey): PickResult {
  const v = norm(value);
  if (!v || !texts.length) return undefined;
  const all = texts.map((_, i) => i);
  const where = (test: (o: string) => boolean) => all.filter((i) => test(norm(texts[i])));
  let ambiguity: PickResult;
  const strategies: Array<() => number[]> = [
    () => where((o) => o === v),
    () => {
      // Country and state synonyms name the same place, so the first synonym present is the answer.
      if (key === "country") { const family = countryFamily(v); return family ? where((o) => family.includes(o)).slice(0, 1) : []; }
      if (key === "region") {
        const full = US_STATES[value.trim().toUpperCase()];
        const abbr = Object.entries(US_STATES).find(([, name]) => norm(name) === v)?.[0];
        return where((o) => Boolean((full && o === norm(full)) || (abbr && o === norm(abbr)))).slice(0, 1);
      }
      if (key === "degree") { const level = degreeLevel(value); return level ? where((o) => degreeLevel(o) === level) : []; }
      if (key === "yearsExperience" || /^\d+(\.\d+)?$/.test(v)) {
        const n = Number(v);
        return Number.isFinite(n) ? all.filter((i) => { const r = numericRange(texts[i]); return r ? n >= r[0] && n <= r[1] : false; }) : [];
      }
      return [];
    },
    () => (/^(yes|no)\b/.test(v) ? where((o) => o.split(/\W/)[0] === v.split(/\W/)[0]) : []),
    // Places with abbreviated parts ("Austin, TX" ↔ "Austin, Texas, United States"): the same place, written out.
    () => {
      if (!v.includes(",")) return [];
      const cv = canonPlace(value);
      const same = where((o) => canonPlace(o) === cv);
      const hits = same.length ? same : all.filter((i) => boundaryMatch(canonPlace(texts[i]), cv));
      // Options that are the same place written differently are one answer.
      return new Set(hits.map((i) => canonPlace(texts[i]))).size === 1 ? hits.slice(0, 1) : hits;
    },
    () => (v.length >= 2 ? where((o) => boundaryMatch(o, v)) : []),
  ];
  for (const strategy of strategies) {
    const result = unique(texts, strategy());
    if (result && "index" in result) return result;
    ambiguity ??= result;
  }
  return ambiguity;
}
