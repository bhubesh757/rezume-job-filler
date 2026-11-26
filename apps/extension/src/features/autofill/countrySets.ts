// Country answer sets (#4): answers that depend on where the job is (phone code, notice period, CTC in LPA, work
// authorisation…). Pure: storage is injected; nothing here touches chrome.* or the DOM.
// Defaults never invent facts: every template answer starts empty until the user fills it in.
import { COUNTRY_SETS_KEY, type CountryAnswerSet } from "../journey/contracts";
import type { SavedAnswer } from "./chrome-api";
import { findSavedAnswer, isSensitiveQuestion, meaningKey, meaningScore } from "./corrections";

export { COUNTRY_SETS_KEY };

// ---------- where is the job? ----------

type Signal = [phrase: string, country: string, weight: number];

/** Country names and well-known forms (weight 3), states/provinces (2), cities (1). Lower case, no diacritics. */
const SIGNALS: Signal[] = [
  // countries
  ...["india", "bharat", "republic of india"].map((p): Signal => [p, "IN", 3]),
  ...["united states", "united states of america", "usa", "u.s.a.", "u.s."].map((p): Signal => [p, "US", 3]),
  ...["united kingdom", "uk", "u.k.", "great britain", "britain", "england", "scotland", "wales", "northern ireland"].map((p): Signal => [p, "GB", 3]),
  ...["germany", "deutschland"].map((p): Signal => [p, "DE", 3]),
  ...["singapore"].map((p): Signal => [p, "SG", 3]),
  ...["united arab emirates", "uae", "u.a.e.", "emirates"].map((p): Signal => [p, "AE", 3]),
  ...["canada"].map((p): Signal => [p, "CA", 3]),
  ...["australia"].map((p): Signal => [p, "AU", 3]),
  ["ireland", "IE", 3], ["netherlands", "NL", 3], ["france", "FR", 3], ["japan", "JP", 3], ["new zealand", "NZ", 3], ["poland", "PL", 3], ["spain", "ES", 3],
  ["sri lanka", "LK", 3], ["philippines", "PH", 3], ["malaysia", "MY", 3], ["saudi arabia", "SA", 3], ["qatar", "QA", 3],
  // Indian states / regions
  ...["karnataka", "maharashtra", "telangana", "tamil nadu", "kerala", "haryana", "uttar pradesh", "west bengal", "gujarat", "rajasthan", "andhra pradesh",
    "madhya pradesh", "punjab", "odisha", "delhi ncr", "ncr", "goa"].map((p): Signal => [p, "IN", 2]),
  // US states (unambiguous full names)
  ...["california", "texas", "washington state", "massachusetts", "illinois", "colorado", "florida", "virginia", "north carolina", "oregon", "arizona",
    "new jersey", "pennsylvania", "ohio", "michigan", "minnesota", "utah", "tennessee", "indiana", "wisconsin", "maryland", "missouri", "connecticut",
    "silicon valley", "bay area", "sf bay area", "new england"].map((p): Signal => [p, "US", 2]),
  // Canadian provinces, Australian states, German states
  ...["ontario", "british columbia", "quebec", "québec", "alberta", "nova scotia", "manitoba", "saskatchewan", "new brunswick"].map((p): Signal => [p, "CA", 2]),
  ...["new south wales", "queensland", "western australia", "south australia", "tasmania"].map((p): Signal => [p, "AU", 2]),
  ...["bavaria", "bayern", "baden-wurttemberg", "baden-württemberg", "hesse", "hessen", "nordrhein-westfalen"].map((p): Signal => [p, "DE", 2]),
  // cities
  ...["bangalore", "bengaluru", "hyderabad", "secunderabad", "pune", "mumbai", "navi mumbai", "bombay", "thane", "delhi", "new delhi", "gurgaon", "gurugram",
    "noida", "greater noida", "ghaziabad", "faridabad", "chennai", "madras", "kolkata", "calcutta", "ahmedabad", "gandhinagar", "kochi", "cochin", "trivandrum",
    "thiruvananthapuram", "coimbatore", "madurai", "vellore", "jaipur", "indore", "bhopal", "chandigarh", "mohali", "nagpur", "vadodara", "surat",
    "bhubaneswar", "mysore", "mysuru", "mangalore", "mangaluru", "lucknow", "kanpur", "vizag", "visakhapatnam", "vijayawada", "patna", "ranchi", "guwahati",
    "dehradun", "nashik", "aurangabad", "hubli", "tiruchirappalli", "trichy"].map((p): Signal => [p, "IN", 1]),
  ...["new york", "new york city", "nyc", "san francisco", "seattle", "austin", "boston", "chicago", "los angeles", "san jose", "mountain view", "palo alto",
    "sunnyvale", "menlo park", "cupertino", "redmond", "bellevue", "denver", "atlanta", "dallas", "houston", "miami", "washington dc", "washington, d.c.",
    "phoenix", "philadelphia", "pittsburgh", "raleigh", "nashville", "salt lake city", "san diego", "indianapolis", "minneapolis", "detroit", "charlotte",
    "columbus", "jersey city", "brooklyn", "manhattan", "irvine", "santa clara", "plano", "boulder"].map((p): Signal => [p, "US", 1]),
  ...["london", "manchester", "edinburgh", "glasgow", "bristol", "leeds", "belfast", "cardiff", "liverpool", "sheffield", "nottingham", "milton keynes"].map((p): Signal => [p, "GB", 1]),
  ...["berlin", "munich", "münchen", "munchen", "hamburg", "frankfurt", "cologne", "köln", "koln", "stuttgart", "düsseldorf", "dusseldorf", "leipzig", "dresden", "nuremberg", "nürnberg"].map((p): Signal => [p, "DE", 1]),
  ...["dubai", "abu dhabi", "sharjah", "ajman"].map((p): Signal => [p, "AE", 1]),
  ...["toronto", "vancouver", "montreal", "montréal", "ottawa", "calgary", "edmonton", "mississauga", "winnipeg", "kitchener"].map((p): Signal => [p, "CA", 1]),
  ...["sydney", "melbourne", "brisbane", "perth", "adelaide", "canberra", "hobart", "gold coast", "victoria"].map((p): Signal => [p, "AU", 1]),
];
// Longest first, so "new south wales" is read before "wales" and "new delhi" before "delhi".
SIGNALS.sort((a, b) => b[0].length - a[0].length);

/** Upper-case codes after a comma or dash ("Austin, TX", "Pune, MH", "Toronto, ON"). Some codes are ambiguous. */
const CODES: Record<string, string[]> = {
  ...Object.fromEntries(["AL", "AK", "AZ", "AR", "CO", "CT", "FL", "HI", "ID", "IL", "IA", "KS", "KY", "LA", "ME", "MD", "MA", "MI", "MN", "MS", "MO", "MT",
    "NE", "NV", "NH", "NJ", "NM", "NY", "NC", "ND", "OH", "OK", "OR", "RI", "SC", "SD", "UT", "VT", "VA", "WV", "WI", "WY", "DC", "TX"].map((c) => [c, ["US"]])),
  CA: ["US", "CA"], DE: ["US", "DE"], GA: ["US"], PA: ["US"], IN: ["US", "IN"], TN: ["US", "IN"], WA: ["US", "AU"],
  ON: ["CA"], BC: ["CA"], QC: ["CA"], AB: ["CA"], MB: ["CA"], SK: ["CA"], NS: ["CA"], NB: ["CA"], NL: ["CA", "NL"], PE: ["CA"],
  NSW: ["AU"], VIC: ["AU"], QLD: ["AU"], TAS: ["AU"], ACT: ["AU"], NT: ["AU"], SA: ["AU"],
  MH: ["IN"], KA: ["IN"], TS: ["IN"], TG: ["IN"], DL: ["IN"], UP: ["IN"], WB: ["IN"], GJ: ["IN"], RJ: ["IN"], KL: ["IN"], HR: ["IN"], AP: ["IN"], KAR: ["IN"],
  US: ["US"], USA: ["US"], UK: ["GB"], GB: ["GB"], UAE: ["AE"], AE: ["AE"], SG: ["SG"], AU: ["AU"], IND: ["IN"],
};

const fold = (s: string) => s.normalize("NFKD").replace(/[̀-ͯ]/g, "");
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const SIGNAL_RES = SIGNALS.map(([phrase, country, weight]) => ({
  re: new RegExp(`(?<![a-z0-9])${escape(fold(phrase)).replace(/ /g, "[\\s-]+")}(?![a-z0-9])`, "g"), country, weight,
}));

/**
 * ISO 3166-1 alpha-2 country of a job location ("Bangalore, India" → "IN", "Austin, TX" → "US", "Remote - India" → "IN").
 * Undefined when there is no signal or the signals disagree ("India or United States", "Remote").
 */
export function countryFromLocation(text: string | undefined | null): string | undefined {
  const raw = (text ?? "").trim().slice(0, 300);
  if (!raw) return undefined;
  const scores = new Map<string, number>();
  const add = (country: string, weight: number) => scores.set(country, (scores.get(country) ?? 0) + weight);
  let lower = fold(raw).toLowerCase();
  for (const { re, country, weight } of SIGNAL_RES) {
    re.lastIndex = 0;
    lower = lower.replace(re, (m) => { add(country, weight); return " ".repeat(m.length); });
  }
  // Codes stay case-sensitive: "IN" after a comma is a code, "in" is a word.
  for (const m of fold(raw).matchAll(/(?:^|[,(\-–|/·]\s*|\s)([A-Z]{2,3})(?=\s*(?:$|[,)\-–|/·])|\s+(?:\d|[Rr]emote\b|[Oo]nly\b|[Bb]ased\b))/g)) {
    const countries = CODES[m[1]];
    if (countries) for (const c of countries) add(c, 2 / countries.length);
  }
  const ranked = [...scores.entries()].sort((a, b) => b[1] - a[1]);
  if (!ranked.length) return undefined;
  if (ranked.length > 1 && Math.abs(ranked[0][1] - ranked[1][1]) < 0.5) return undefined;
  return ranked[0][0];
}

// ---------- default sets ----------

export interface CountryQuestion { key: string; question: string; hint?: string }
interface Template { phoneCode: string; questions: Array<{ question: string; hint?: string }> }

const TEMPLATES: Record<string, Template> = {
  IN: { phoneCode: "+91", questions: [
    { question: "Notice period", hint: "e.g. Immediate, 30 days, 60 days, 90 days" },
    { question: "Current CTC (LPA)", hint: "Annual cost to company in lakhs per annum, e.g. 6.5" },
    { question: "Expected CTC (LPA)", hint: "Lakhs per annum, e.g. 9" },
    { question: "Are you authorised to work in India?", hint: "Yes / No" },
    { question: "Preferred work location", hint: "e.g. Bengaluru, Hyderabad, Remote" },
    { question: "Willing to relocate", hint: "Yes / No" },
  ] },
  US: { phoneCode: "+1", questions: [
    { question: "Are you legally authorized to work in the United States?", hint: "Yes / No" },
    { question: "Will you now or in the future require visa sponsorship?", hint: "Yes / No" },
    { question: "Desired salary (USD per year)" },
    { question: "Earliest start date" },
    { question: "Willing to relocate", hint: "Yes / No" },
  ] },
  GB: { phoneCode: "+44", questions: [
    { question: "Do you have the right to work in the UK?", hint: "Yes / No" },
    { question: "Will you require visa sponsorship?", hint: "Yes / No" },
    { question: "Expected salary (GBP per year)" },
    { question: "Notice period", hint: "e.g. 1 month" },
  ] },
  DE: { phoneCode: "+49", questions: [
    { question: "Do you have a work permit for Germany / the EU?", hint: "Yes / No" },
    { question: "Expected salary (EUR gross per year)" },
    { question: "Notice period", hint: "Kündigungsfrist, e.g. 3 months" },
    { question: "German language level", hint: "e.g. B1, C1, native" },
  ] },
  SG: { phoneCode: "+65", questions: [
    { question: "Do you require a work pass to work in Singapore?", hint: "Yes / No" },
    { question: "Expected monthly salary (SGD)" },
    { question: "Notice period" },
  ] },
  AE: { phoneCode: "+971", questions: [
    { question: "Current visa status in the UAE" },
    { question: "Expected monthly salary (AED)" },
    { question: "Notice period" },
  ] },
  CA: { phoneCode: "+1", questions: [
    { question: "Are you legally eligible to work in Canada?", hint: "Yes / No" },
    { question: "Expected salary (CAD per year)" },
    { question: "Notice period" },
  ] },
  AU: { phoneCode: "+61", questions: [
    { question: "Do you have the right to work in Australia?", hint: "Yes / No" },
    { question: "Expected salary (AUD per year, incl. super?)" },
    { question: "Notice period" },
  ] },
};
const GENERIC: Template = { phoneCode: "", questions: [{ question: "Notice period" }, { question: "Expected salary" }, { question: "Willing to relocate", hint: "Yes / No" }] };

export const SUPPORTED_COUNTRIES = Object.keys(TEMPLATES);

/** The questions a country's set holds, with their meaning keys (what `CountryAnswerSet.answers` is keyed by). */
export function countryQuestions(country: string): CountryQuestion[] {
  return (TEMPLATES[country?.toUpperCase()] ?? GENERIC).questions.map((q) => ({ key: meaningKey(q.question), question: q.question, ...(q.hint ? { hint: q.hint } : {}) }));
}

export function phoneCodeFor(country: string): string {
  return (TEMPLATES[country?.toUpperCase()] ?? GENERIC).phoneCode;
}

/** A new, empty set for `country` (answers are blank: the user fills them in). */
export function defaultCountrySet(country: string, now: Date | string = new Date()): CountryAnswerSet {
  const code = (country ?? "").toUpperCase();
  return {
    country: code,
    phoneCode: phoneCodeFor(code),
    answers: Object.fromEntries(countryQuestions(code).map((q) => [q.key, ""])),
    updatedAt: typeof now === "string" ? now : now.toISOString(),
  };
}

/** Pure: sets the answer for `question` (by meaning key) in a set; an empty answer clears it. */
export function setCountryAnswer(set: CountryAnswerSet, question: string, answer: string, now: Date | string = new Date()): CountryAnswerSet {
  const key = meaningKey(question);
  if (!key) return set;
  return { ...set, answers: { ...set.answers, [key]: (answer ?? "").trim().slice(0, 4000) }, updatedAt: typeof now === "string" ? now : now.toISOString() };
}

// ---------- storage (injected) ----------

export type CountrySets = Record<string, CountryAnswerSet>;
export interface SetsStorage { get(key: string): Promise<Record<string, unknown>>; set(items: Record<string, unknown>): Promise<void> }

const isSet = (v: unknown): v is CountryAnswerSet => Boolean(v) && typeof v === "object"
  && typeof (v as CountryAnswerSet).country === "string" && /^[A-Z]{2}$/.test((v as CountryAnswerSet).country)
  && typeof (v as CountryAnswerSet).phoneCode === "string" && typeof (v as CountryAnswerSet).updatedAt === "string"
  && Boolean((v as CountryAnswerSet).answers) && typeof (v as CountryAnswerSet).answers === "object"
  && Object.values((v as CountryAnswerSet).answers).every((a) => typeof a === "string");

export async function getCountrySets(storage: SetsStorage): Promise<CountrySets> {
  try {
    const raw = (await storage.get(COUNTRY_SETS_KEY))[COUNTRY_SETS_KEY];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    return Object.fromEntries(Object.entries(raw as Record<string, unknown>).filter(([k, v]) => isSet(v) && (v as CountryAnswerSet).country === k)) as CountrySets;
  } catch { return {}; }
}

export async function getCountrySet(storage: SetsStorage, country: string): Promise<CountryAnswerSet> {
  const code = (country ?? "").toUpperCase();
  return (await getCountrySets(storage))[code] ?? defaultCountrySet(code);
}

export async function saveCountrySet(storage: SetsStorage, set: CountryAnswerSet): Promise<CountrySets> {
  if (!isSet(set)) throw new Error("A country answer set needs a two-letter country code, a phone code and text answers.");
  const next = { ...(await getCountrySets(storage)), [set.country]: set };
  await storage.set({ [COUNTRY_SETS_KEY]: next });
  return next;
}

// ---------- lookup ----------

export interface CountryContext {
  sets: CountrySets;
  /** ISO2 country of the job, e.g. from countryFromLocation(job.location). */
  country?: string;
  /** Standing consent for sensitive questions (work authorisation, sponsorship). Off by default. */
  allowSensitive?: boolean;
}

/** The user's country-specific answer for `question`, if the set for `country` has a non-empty one. */
export function findCountryAnswer(ctx: CountryContext | undefined, question: string, minScore = 0.8): { answer: SavedAnswer; score: number; key: string } | undefined {
  const code = ctx?.country?.toUpperCase();
  const set = code ? ctx?.sets?.[code] : undefined;
  if (!set || !question?.trim()) return undefined;
  if (isSensitiveQuestion(question) && !ctx?.allowSensitive) return undefined;
  const templates = new Map(countryQuestions(code!).map((q) => [q.key, q.question]));
  let best: { answer: SavedAnswer; score: number; key: string } | undefined;
  for (const [key, value] of Object.entries(set.answers)) {
    if (!value?.trim()) continue;
    const asked = templates.get(key) ?? key;
    const score = Math.max(meaningScore(question, asked), meaningKey(question) === key ? 1 : 0);
    if (score >= minScore && (!best || score > best.score)) {
      best = { key, score, answer: { id: `country:${code}:${key}`, question: asked, answer: value, updatedAt: set.updatedAt } };
    }
  }
  return best;
}

/**
 * Saved-answer lookup with country sets: a country-specific answer wins over a generic saved answer for the same
 * meaning (and on a tie); otherwise the better match wins. Without a country context this is findSavedAnswer.
 */
export function findAnswerWithCountry(answers: SavedAnswer[], question: string, ctx?: CountryContext, minScore = 0.8): { answer: SavedAnswer; score: number; country?: string } | undefined {
  const generic = findSavedAnswer(answers, question, minScore);
  const local = findCountryAnswer(ctx, question, minScore);
  if (!local) return generic;
  const fromCountry = { answer: local.answer, score: local.score, country: ctx!.country!.toUpperCase() };
  if (!generic) return fromCountry;
  if (meaningKey(generic.answer.question) === local.key) return fromCountry;
  return local.score >= generic.score ? fromCountry : generic;
}
