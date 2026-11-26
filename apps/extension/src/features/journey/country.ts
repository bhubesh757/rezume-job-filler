// Which country's answers the panel fills for (#4, display side). Pure. Answer sets themselves belong to Agent C.
import type { CountryAnswerSet } from "./contracts";
import { countryFromLocation } from "../autofill/countrySets";

export const COUNTRY_NAMES: Record<string, string> = {
  IN: "India", US: "United States", GB: "United Kingdom", CA: "Canada", DE: "Germany", SG: "Singapore", AE: "United Arab Emirates", AU: "Australia", NL: "Netherlands", IE: "Ireland",
};

/** Words in a job location / URL that point at a country. Whole-word, case-insensitive. */
const HINTS: Array<[string, RegExp]> = [
  ["IN", /\b(india|bengaluru|bangalore|chennai|hyderabad|pune|mumbai|gurugram|gurgaon|noida|new delhi|delhi|kolkata|coimbatore|kochi|ahmedabad)\b/i],
  ["US", /\b(united states|usa|u\.s\.|new york|san francisco|seattle|austin|boston|chicago|california|texas|remote,? us)\b/i],
  ["GB", /\b(united kingdom|uk|london|manchester|edinburgh|england|scotland)\b/i],
  ["CA", /\b(canada|toronto|vancouver|montreal|ontario)\b/i],
  ["DE", /\b(germany|berlin|munich|münchen|hamburg)\b/i],
  ["SG", /\bsingapore\b/i],
  ["AE", /\b(united arab emirates|uae|dubai|abu dhabi)\b/i],
  ["AU", /\b(australia|sydney|melbourne)\b/i],
  ["NL", /\b(netherlands|amsterdam|rotterdam)\b/i],
  ["IE", /\b(ireland|dublin)\b/i],
];
const TLD: Record<string, string> = { in: "IN", uk: "GB", ca: "CA", de: "DE", sg: "SG", ae: "AE", au: "AU", nl: "NL", ie: "IE" };

/** Country the job is in, from its location text, then the description, then the site's country domain. */
export function detectCountry(job: { location?: string; description?: string; url?: string } | undefined): string | undefined {
  if (!job) return undefined;
  // The answers feature's resolver (countries, states and cities, ambiguity-aware) speaks first for the location.
  const resolved = countryFromLocation(job.location);
  if (resolved) return resolved;
  for (const text of [job.location, job.description?.slice(0, 1500)]) {
    if (!text) continue;
    const hit = HINTS.find(([, re]) => re.test(text));
    if (hit) return hit[0];
  }
  try {
    const host = new URL(job.url ?? "").hostname;
    const tld = host.split(".").pop() ?? "";
    if (TLD[tld]) return TLD[tld];
  } catch { /* no url */ }
  return undefined;
}

/** Answer sets from storage: an array of sets or a record keyed by country. Invalid entries are dropped. */
export function normalizeSets(raw: unknown): CountryAnswerSet[] {
  const list = Array.isArray(raw) ? raw : raw && typeof raw === "object" ? Object.values(raw as Record<string, unknown>) : [];
  return list.filter((s): s is CountryAnswerSet => Boolean(s) && typeof (s as CountryAnswerSet).country === "string" && /^[A-Z]{2}$/.test((s as CountryAnswerSet).country));
}

export interface CountryChoice { country: string; name: string; phoneCode?: string; hasAnswers: boolean }

/** The set to fill with: the job's country if we have answers for it; else the only set; else the job's country without answers. */
export function countryFor(job: Parameters<typeof detectCountry>[0], sets: CountryAnswerSet[]): CountryChoice | undefined {
  const found = detectCountry(job);
  const set = (found && sets.find((s) => s.country === found)) || (!found && sets.length === 1 ? sets[0] : undefined);
  const code = set?.country ?? found;
  if (!code) return undefined;
  return { country: code, name: COUNTRY_NAMES[code] ?? code, ...(set?.phoneCode ? { phoneCode: set.phoneCode } : {}), hasAnswers: Boolean(set) };
}

/** "Filling for India (+91)" / "Job in Canada · no answer set yet". */
export function countryLine(choice: CountryChoice | undefined): string {
  if (!choice) return "Country not stated";
  if (!choice.hasAnswers) return `Job in ${choice.name} · no answer set yet`;
  return `Filling for ${choice.name}${choice.phoneCode ? ` (${choice.phoneCode})` : ""}`;
}
