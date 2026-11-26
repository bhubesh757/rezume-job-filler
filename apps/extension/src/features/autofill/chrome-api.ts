// Field matching for autofill: runs in the extension, never on the page. Pure functions, unit-tested.
import type { FieldCandidate, FieldDescriptor, FieldMappingResponse, ResumeProfile } from "@rezume/contracts";
import type { FileFieldDescriptor } from "../library/types";
import { findSavedAnswer as findByMeaning } from "./corrections";
import { findAnswerWithCountry, type CountryContext } from "./countrySets";

export type FieldKind = "text" | "textarea" | "select" | "radio" | "checkbox" | "combobox";

export interface ScannedField extends FieldDescriptor {
  hasValue: boolean;
  question?: string;
  context?: string;
  kind?: FieldKind;
  /**
   * Autopilot safety class from the page engine (classifyQuestion in src/engine/questions.ts). Fields other than
   * "normal" are listed only by a guarded scan (RJF_SCAN_PAGE with includeGuarded: true) and are never matched
   * to profile facts here; secrets are never listed at all.
   */
  qclass?: "secret" | "sensitive" | "eeo" | "declaration" | "marketing" | "normal";
  /** For declaration / opt-in tick boxes: the standing consent that covers it. */
  declaration?: "truthfulness" | "dataProcessing" | "demographicProcessing" | "marketing" | "other";
  /** Segmented date (inputType "date"), e.g. "MM/YYYY"; fill with "YYYY-MM" or "YYYY-MM-DD". */
  dateFormat?: string;
  /** Multi-select prompt: fill with "A; B" (or a category path "Job Board > LinkedIn"). */
  multi?: boolean;
  /** v0.12: meaning from the rules' question synonyms (e.g. "notice_period", "expected_ctc"), set by the page engine. */
  intent?: string;
}

/** Rules intents that map to a saved-answer meaning: the canonical question used to look the answer up. */
const INTENT_QUESTION: Record<string, string> = { notice_period: "What is your notice period?", expected_ctc: "Expected salary" };

/** FillItem `eeoDecline: true` (alias `decline: true`) picks the question's "prefer not to answer" option (voluntary EEO only). */
export interface DeclineFillItem { fieldId: string; value: string; eeoDecline: true }

/** `key` (a profile fact such as "country" or "degree") lets the page match lazily loaded dropdown options. */
export interface FillItem { fieldId: string; value: string; key?: string }
export interface FillResult { fieldId: string; ok: boolean; reason?: string }
export interface AutofillMessenger { sendMessage(message: Record<string, unknown>): Promise<unknown> }

export type CandidateSource = "profile" | "answer" | "ai";
export interface AutofillCandidate extends FieldCandidate { source: CandidateSource; factKey?: string }
export interface SavedAnswer { id: string; question: string; answer: string; updatedAt: string; uses?: number }

export function extensionRuntime(): AutofillMessenger | undefined {
  return (globalThis as typeof globalThis & { chrome?: { runtime?: AutofillMessenger } }).chrome?.runtime;
}

export interface ScanResponse { ok: true; fields: ScannedField[]; fileFields?: FileFieldDescriptor[]; pageTitle?: string }

/** Older pages/engines may omit `fileFields`; only `fields` is required. */
export function isScanResponse(value: unknown): value is ScanResponse {
  if (!value || typeof value !== "object") return false;
  const result = value as { ok?: unknown; fields?: unknown };
  return result.ok === true && Array.isArray(result.fields);
}

/** The well-formed file inputs in a scan response (empty when the response has none). */
export function scannedFileFields(value: unknown): FileFieldDescriptor[] {
  const list = value && typeof value === "object" ? (value as { fileFields?: unknown }).fileFields : undefined;
  if (!Array.isArray(list)) return [];
  return list.filter((f): f is FileFieldDescriptor => Boolean(f) && typeof f === "object"
    && typeof (f as FileFieldDescriptor).id === "string" && typeof (f as FileFieldDescriptor).label === "string")
    .map((f) => ({ ...f, multiple: Boolean(f.multiple), required: Boolean(f.required), looksLikeResume: Boolean(f.looksLikeResume),
      currentFiles: Array.isArray(f.currentFiles) ? f.currentFiles.filter((n) => typeof n === "string") : [] }));
}

// ---------- profile facts ----------

const monthIndex = (date?: string) => {
  const m = date?.match(/^(\d{4})(?:-(\d{2}))?/);
  return m ? Number(m[1]) * 12 + (m[2] ? Number(m[2]) - 1 : 0) : undefined;
};

/** Total years of experience from non-overlapping role date ranges (ongoing roles count to today). */
export function yearsOfExperience(profile: ResumeProfile, today = new Date()): number | undefined {
  const now = today.getFullYear() * 12 + today.getMonth();
  const ranges = profile.experience
    .map((e) => [monthIndex(e.startDate), e.current || !e.endDate || /present/i.test(e.endDate) ? now : monthIndex(e.endDate)] as const)
    .filter((r): r is readonly [number, number] => r[0] !== undefined && r[1] !== undefined && r[1] >= r[0])
    .sort((a, b) => a[0] - b[0]);
  if (!ranges.length) return undefined;
  let total = 0;
  let [start, end] = ranges[0];
  for (const [s, e] of ranges.slice(1)) {
    if (s <= end) end = Math.max(end, e);
    else { total += end - start; [start, end] = [s, e]; }
  }
  total += end - start;
  return Math.round((total / 12) * 10) / 10;
}

function mostRecentRole(profile: ResumeProfile) {
  const current = profile.experience.find((e) => e.current || /present/i.test(e.endDate ?? ""));
  if (current) return current;
  return [...profile.experience]
    .filter((e) => e.title || e.employer)
    .sort((a, b) => (monthIndex(b.endDate ?? b.startDate) ?? -1) - (monthIndex(a.endDate ?? a.startDate) ?? -1))[0] ?? profile.experience[0];
}

function mostRecentEducation(profile: ResumeProfile) {
  return [...profile.education].sort((a, b) => (monthIndex(b.endDate ?? b.startDate) ?? (b.endDate === "Present" ? 99999 : -1))
    - (monthIndex(a.endDate ?? a.startDate) ?? (a.endDate === "Present" ? 99999 : -1)))[0];
}

/** Every profile value autofill can use, keyed by fact name. Empty strings mean "not in your profile". */
export function flattenProfile(profile: ResumeProfile, today = new Date()): Record<string, string> {
  const links = profile.contact.links;
  const fullName = profile.contact.fullName.trim();
  const nameParts = fullName.split(/\s+/).filter(Boolean);
  const location = profile.contact.location?.trim() ?? "";
  const locParts = location.split(",").map((p) => p.trim()).filter(Boolean);
  const role = mostRecentRole(profile);
  const edu = mostRecentEducation(profile);
  const years = yearsOfExperience(profile, today);
  const gradYear = edu?.endDate?.match(/^\d{4}/)?.[0] ?? "";
  const gpa = (edu?.details ?? "").match(/\b(?:c?gpa|grade point average)\s*[:\-]?\s*([\d.]+(?:\s*\/\s*[\d.]+)?)/i)?.[1] ?? "";
  return {
    fullName,
    firstName: nameParts[0] ?? "",
    lastName: nameParts.length > 1 ? nameParts[nameParts.length - 1] : "",
    email: profile.contact.email ?? "",
    phone: profile.contact.phone ?? "",
    location,
    city: locParts[0] ?? "",
    region: locParts.length >= 3 ? locParts[1] : locParts.length === 2 && US_STATES[locParts[1].toUpperCase()] ? locParts[1] : "",
    country: locParts.length >= 3 ? locParts[locParts.length - 1] : locParts.length === 2 && !US_STATES[locParts[1].toUpperCase()] ? locParts[1] : locParts.length === 2 ? "United States" : "",
    postalCode: "",
    streetAddress: "",
    website: profile.contact.website ?? "",
    linkedin: links.find((l) => /linkedin/i.test(`${l.label} ${l.url}`))?.url ?? "",
    github: links.find((l) => /github/i.test(`${l.label} ${l.url}`))?.url ?? "",
    headline: profile.headline ?? "",
    currentTitle: role?.title ?? "",
    currentEmployer: role?.employer ?? "",
    yearsExperience: years === undefined ? "" : String(Math.floor(years)),
    school: edu?.institution ?? "",
    degree: edu?.degree ?? "",
    fieldOfStudy: edu?.field ?? "",
    graduationYear: gradYear,
    gpa,
    skills: profile.skills.map((s) => s.name).join(", "),
    summary: profile.summary?.text ?? "",
  };
}

export const PROFILE_FACT_LABELS: Record<string, string> = {
  fullName: "full name", firstName: "first name", lastName: "last name", email: "email", phone: "phone",
  location: "location", city: "city", region: "state / region", country: "country", postalCode: "postal code", streetAddress: "street address",
  website: "website", linkedin: "LinkedIn URL", github: "GitHub URL", headline: "headline",
  currentTitle: "current job title", currentEmployer: "current employer", yearsExperience: "years of experience",
  school: "school", degree: "degree", fieldOfStudy: "field of study", graduationYear: "graduation year", gpa: "GPA",
  skills: "skills", summary: "summary",
};
export const MISSING_PREFIX = "Missing from your profile: ";

// ---------- sensitivity ----------

const SENSITIVE = /password|passwd|passcode|\botp\b|one.?time.?(code|password|passcode|pin|token)|verification.?(code|pin|token)|verify.?code|confirmation.?code|auth(entication|orization)?.?code|access.?code|security.?(code|pin)|\b2fa\b|\bmfa\b|two.?(factor|step)|multi.?factor|\bpin\b(?!\s*-?code)|pin.?number|sms.?code|\btotp\b|\bssn\b|social.?security|national.?id|national.?insurance|aadhaa?r|\bpan\b.?(card|number|no\b|num\b|#|details|id\b)|^\W*pan\W*$|permanent account number|\buan\b|universal account number|\bifsc\b|passport|government.?id|tax.?id|credit.?card|card.?number|cvv|payment|bank.?account|routing.?number|iban|\brace\b|ethnic|gender|pronoun|sexual.?orientation|disabilit|veteran|military.?status|religio|date.?of.?birth|birth.?date|\bdob\b|\bage\b|marital|citizenship|visa|work.?(permit|authori[sz]ation)|authori[sz]ed to work|legally (authori[sz]ed|eligible)|sponsor(ship)?|criminal|convict|felony|background.?check|demographic|self.?identif|consent|captcha|recaptcha|hcaptcha|i (agree|accept|acknowledge|certify|confirm)|agree to|terms.?(and|&).?conditions|privacy.?policy|salary.?history|(current|previous|present|last).?((annual|fixed|gross|total|monthly)\s+)?(salary|compensation|ctc|package)|\bcctc\b/i;

/** A question that is only "PAN" (India's tax id), however the field is named. */
const BARE_PAN = /^\W*pan\W*$/i;

export function isSensitiveField(field: FieldDescriptor & { question?: string }): boolean {
  if (BARE_PAN.test(field.question || field.label || "")) return true;
  return SENSITIVE.test([field.label, field.question, field.name, field.id, field.placeholder, field.autocomplete, field.inputType].filter(Boolean).join(" "));
}

// ---------- classification rules ----------

interface Rule { key: string; text: RegExp; attr?: RegExp; autocomplete?: string[]; not?: RegExp; kinds?: FieldKind[]; types?: string[]; cap?: number }

const PERSON_ELSE = /company|employer|organi[sz]ation|school|universit|institut|referen|referr|emergency|manager|recruiter|supervisor|preferred|middle|nick|maiden|father|mother|parent|spouse|guardian|business|project|file|user ?name|account|contact person/i;

const RULES: Rule[] = [
  { key: "email", text: /e-?mail/i, attr: /e-?mail/i, autocomplete: ["email"], types: ["email"], not: /referen|referr|emergency|manager|recruiter|supervisor/i },
  { key: "firstName", text: /\b(first|given|fore)\s*name\b|^first\b/i, attr: /first.?name|given.?name|\bf_?name\b|firstname/i, autocomplete: ["given-name"], not: PERSON_ELSE },
  { key: "lastName", text: /\b(last|family)\s*name\b|surname/i, attr: /last.?name|family.?name|surname|\bl_?name\b|lastname/i, autocomplete: ["family-name"], not: PERSON_ELSE },
  { key: "fullName", text: /\bfull\s*name\b|^\s*(your\s+)?name\b|applicant'?s? name|candidate'?s? name|legal name/i, attr: /full.?name|^name$|applicant.?name|candidate.?name/i, autocomplete: ["name"], not: PERSON_ELSE },
  { key: "phone", text: /phone|mobile|\bcell\b|telephone|\btel\b|contact number|whats\s*app/i, attr: /phone|mobile|\btel\b|cell/i, autocomplete: ["tel", "tel-national"], types: ["tel"], not: /(?<!(with|incl\w*|plus|and)\s+(the\s+|your\s+|a\s+)?)\b(country|dial|area)[ -]?code\b|extension|\bext\b|referen|referr|emergency|fax|device|phone type|type of (phone|number)|number type/i },
  { key: "linkedin", text: /linked\s*-?in/i, attr: /linked.?in/i },
  { key: "github", text: /git\s*hub/i, attr: /github/i },
  { key: "website", text: /website|portfolio|personal (site|url|page|link)|home\s*page|\bblog\b/i, attr: /website|portfolio|homepage|personal.?url/i, autocomplete: ["url"], not: /company website|employer|\bother\b|additional|another|linked\s*-?in|git\s*hub/i },
  { key: "city", text: /\bcity\b|\btown\b/i, attr: /\bcity\b/i, autocomplete: ["address-level2"], not: /city\s*(,|\/|&|and|or)\s*(state|province|country|region)|current (city|location)/i },
  { key: "region", text: /\bstate\b|province|\bregion\b|\bcounty\b/i, attr: /\bstate\b|province|region/i, autocomplete: ["address-level1"], not: /statement|united states|state your|why|city\s*(,|\/|&|and)\s*(state|province|region)/i },
  { key: "country", text: /\bcountry\b|\bnation\b/i, attr: /country/i, autocomplete: ["country", "country-name"], not: /code|dial|phone|citizen/i },
  { key: "postalCode", text: /\bzip\b|postal|post\s*code|pin\s*code/i, attr: /zip|postal|postcode/i, autocomplete: ["postal-code"] },
  { key: "streetAddress", text: /street|address line|^address\b|mailing address|home address/i, attr: /street|address.?line|addr1/i, autocomplete: ["street-address", "address-line1"], not: /e-?mail|web|url|ip address/i },
  { key: "location", text: /\blocation\b|where are you (currently )?(located|based)|current (city|location)|based in|place of residence|city\s*(,|\/|&|and)\s*(state|province|country|region)/i, attr: /location/i, not: /preferred|desired|willing|relocat|job location|office/i },
  { key: "headline", text: /headline|professional title|tagline/i, attr: /headline/i },
  // "Total experience (months)" (Keka / Darwinbox split years + months) is not a years field.
  { key: "yearsExperience", text: /years? of (professional |relevant |total |work |industry )?experience|total experience|experience level|level of experience|experience \(?in years\)?|\byoe\b|how many years/i, attr: /years?.?(of.?)?exp|\byoe\b|total.?exp/i, not: /\bmonths?\b/i },
  { key: "currentTitle", text: /(current|present|most recent|latest)\s*(job\s*)?(title|position|role|designation)|^\s*job title|^\s*title\s*\*?$|^\s*position\s*\*?$|designation/i, attr: /current.?title|job.?title|designation/i, autocomplete: ["organization-title"], not: /company|employer|desired|applying|looking for/i },
  { key: "currentEmployer", text: /(current|present|most recent|latest)\s*(company|employer|organi[sz]ation)|(which|what) (company|organi[sz]ation|employer) (do|are) you (currently )?(work|working)|where do you (currently )?work|currently work(ing)? (for|at)|^\s*(company|employer)( name)?\s*\*?$|organi[sz]ation name/i, attr: /current.?(company|employer)|company.?name|employer/i, autocomplete: ["organization"], kinds: ["text", "combobox", "select"], not: /why|website|address|size|industry/i },
  { key: "school", text: /\bschool\b|universit|college|institution|alma mater/i, attr: /school|university|college|institution/i, not: /high school (diploma|graduate)|graduat(ed|ion)? (from )?high|degree|major|field|gpa|year/i },
  { key: "degree", text: /\bdegree\b|qualification|education level|level of education|highest (level of )?education/i, attr: /degree|qualification/i, not: /field|major|area|subject|year|date/i },
  { key: "fieldOfStudy", text: /field of study|\bmajor\b|discipline|area of study|speciali[sz]ation|course of study|concentration|subject/i, attr: /major|field.?of.?study|discipline|speciali/i },
  { key: "graduationYear", text: /graduat|year of (completion|passing)|passing year|completion (date|year)|class of/i, attr: /grad(uation)?.?(year|date)|passing.?year/i, not: /high school/i },
  { key: "gpa", text: /\bc?gpa\b|grade point/i, attr: /\bc?gpa\b/i },
  { key: "skills", text: /\bskills?\b|technologies|tech stack/i, attr: /skills?/i, not: /describe|explain|how|why|example|tell us/i },
  { key: "summary", text: /\bsummary\b|about (yourself|you\b|me\b)|tell us about yourself|\bbio\b|introduce yourself/i, attr: /summary|about.?you|\bbio\b/i, kinds: ["textarea", "text"], cap: 0.8 },
];

const CHOICE_KINDS: FieldKind[] = ["select", "radio", "combobox"];
/** Autocomplete tokens too generic to beat a specific question (e.g. a LinkedIn field marked autocomplete="url"). */
const GENERIC_AUTOCOMPLETE = new Set(["url", "on", "off"]);

function kindOf(field: ScannedField): FieldKind {
  if (field.kind) return field.kind;
  if (field.inputType === "select") return "select";
  if (field.inputType === "textarea") return "textarea";
  if (field.inputType === "radio") return "radio";
  return "text";
}

/** Best profile fact for a field with a confidence score, or undefined. */
export function classifyField(field: ScannedField): { key: string; confidence: number; reason: string } | undefined {
  const question = field.question || field.label.split(" · ")[0] || "";
  const attrs = [field.name, field.id, field.placeholder].filter(Boolean).join(" ");
  const everything = `${field.label} ${question}`;
  const kind = kindOf(field);
  const ac = field.autocomplete?.toLowerCase().split(/\s+/).pop() ?? "";
  // A dropdown of plain names (no "+44"-style dial codes) is judged by its question, not by attribute names
  // such as name="country_code" that describe the stored value.
  const plainChoice = CHOICE_KINDS.includes(kind) && Boolean(field.options?.length) && !field.options!.some((o) => /\+\s?\d/.test(o));
  let best: { key: string; confidence: number; reason: string } | undefined;
  for (const rule of RULES) {
    if (rule.kinds && !rule.kinds.includes(kind)) continue;
    if (rule.not && rule.not.test(plainChoice && question && rule.text.test(question) ? question : everything)) continue;
    let score = 0;
    let reason = "";
    if (ac && rule.autocomplete?.includes(ac)) { score = GENERIC_AUTOCOMPLETE.has(ac) ? 0.82 : 0.99; reason = "Autocomplete attribute match"; }
    else if (question && rule.text.test(question)) { score = question.length > 70 ? 0.86 : 0.95; reason = "Question text match"; }
    else if (rule.text.test(field.label)) { score = 0.9; reason = "Label match"; }
    else if (rule.attr && rule.attr.test(attrs)) { score = 0.84; reason = "Field name match"; }
    else if (rule.types?.includes(field.inputType)) { score = 0.8; reason = "Input type match"; }
    if (!score) continue;
    if (rule.types && kind === "text" && ["email", "tel", "url"].includes(field.inputType) && !rule.types.includes(field.inputType) && !(field.inputType === "url" && ["linkedin", "github", "website"].includes(rule.key))) continue;
    if (rule.cap) score = Math.min(score, rule.cap);
    if (!best || score > best.confidence) best = { key: rule.key, confidence: score, reason };
  }
  if (!best && field.options?.length && /experience/i.test(everything) && field.options.filter((o) => numericRange(o)).length >= Math.max(2, field.options.length - 1)) {
    best = { key: "yearsExperience", confidence: 0.86, reason: "Experience question with year ranges" };
  }
  // Section context: a "Name" inside a references / emergency section is someone else's.
  if (best && /referen|referr|emergency|next of kin/i.test(field.context ?? "") && ["fullName", "firstName", "lastName", "email", "phone"].includes(best.key)) return undefined;
  if (best && best.key === "fullName" && /education|school|universit/i.test(field.context ?? "")) return { ...best, key: "school", confidence: 0.8, reason: "Name field in an education section" };
  return best;
}

// ---------- choice matching (select / radio / combobox) ----------

export const US_STATES: Record<string, string> = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut", DE: "Delaware", FL: "Florida", GA: "Georgia",
  HI: "Hawaii", ID: "Idaho", IL: "Illinois", IN: "Indiana", IA: "Iowa", KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland",
  MA: "Massachusetts", MI: "Michigan", MN: "Minnesota", MS: "Mississippi", MO: "Missouri", MT: "Montana", NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey",
  NM: "New Mexico", NY: "New York", NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania", RI: "Rhode Island", SC: "South Carolina",
  SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah", VT: "Vermont", VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming", DC: "District of Columbia",
};

const COUNTRY_ALIASES: string[][] = [
  ["united states", "united states of america", "usa", "us", "u.s.", "u.s.a.", "america"],
  ["united kingdom", "uk", "u.k.", "great britain", "britain", "england"],
  ["india", "bharat", "republic of india"],
  ["united arab emirates", "uae"],
  ["germany", "deutschland"],
  ["netherlands", "the netherlands", "holland"],
  ["south korea", "korea, republic of", "republic of korea", "korea"],
];

const norm = (s: string) => s.normalize("NFKC").toLocaleLowerCase().replace(/[’']/g, "").replace(/\s+/g, " ").trim();

function degreeLevel(text: string): string | undefined {
  const t = norm(text);
  if (/ph\.?\s?d|doctor|doctorate/.test(t)) return "doctor";
  if (/master|\bm\.?\s?(s|sc|a|tech|e|ca|com|ba)\b|\bmba\b|\bmca\b|\bmsc\b|post ?graduate/.test(t)) return "master";
  if (/bachelor|\bb\.?\s?(s|sc|a|tech|e|ca|com)\b|\bbca\b|\bbsc\b|undergraduate|\bbtech\b|\bbe\b/.test(t)) return "bachelor";
  if (/associate/.test(t)) return "associate";
  if (/diploma/.test(t)) return "diploma";
  if (/high school|secondary|12th|hsc/.test(t)) return "high school";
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

/** The option that best represents a value, or undefined when none clearly does. */
export function matchOption(options: string[] | undefined, value: string, key?: string): string | undefined {
  if (!options?.length || !value.trim()) return undefined;
  const v = norm(value);
  const exact = options.find((o) => norm(o) === v);
  if (exact) return exact;
  if (key === "country") {
    const family = COUNTRY_ALIASES.find((names) => names.includes(v));
    if (family) { const hit = options.find((o) => family.includes(norm(o))); if (hit) return hit; }
  }
  if (key === "region") {
    const full = US_STATES[value.trim().toUpperCase()];
    const abbr = Object.entries(US_STATES).find(([, name]) => norm(name) === v)?.[0];
    const hit = options.find((o) => (full && norm(o) === norm(full)) || (abbr && norm(o) === norm(abbr)));
    if (hit) return hit;
  }
  if (key === "degree") {
    const level = degreeLevel(value);
    // Only when exactly one choice has that level: "Bachelor of Science" must not silently become "Bachelor of Arts".
    if (level) { const hits = [...new Set(options.filter((o) => degreeLevel(o) === level))]; if (hits.length === 1) return hits[0]; }
  }
  if (key === "yearsExperience" || /^\d+(\.\d+)?$/.test(v)) {
    const n = Number(v);
    if (Number.isFinite(n)) {
      const hit = options.find((o) => { const r = numericRange(o); return r ? n >= r[0] && n <= r[1] : false; });
      if (hit) return hit;
    }
  }
  // Several different options for the same yes/no (or the same prefix) is ambiguous: no match, never the first.
  const one = (hits: string[]) => { const distinct = [...new Set(hits.map(norm))]; return distinct.length === 1 ? hits[0] : undefined; };
  if (/^(yes|no)\b/.test(v)) {
    const word = v.split(/\W/)[0];
    const hits = options.filter((o) => norm(o).split(/\W/)[0] === word);
    if (hits.length) return one(hits);
  }
  return v.length >= 2 ? one(options.filter((o) => boundaryMatch(norm(o), v))) : undefined;
}

const WORDCHAR = /[\p{L}\p{N}]/u;
/** Leading text that is only a code before the real label: "US - ", "(US) ", "+1 ". A word such as "West " is not. */
const CODE_LEAD = /^(\(?[a-z0-9+]{1,4}\)|[a-z0-9+]{1,4}\s*[-–—:|]|\+?\d{1,4})\s*$/;

/**
 * Partial match that cannot change meaning: `o` starts with `v` at a word boundary ("Austin, TX" for "Austin"),
 * `v` starts with `o` at a word boundary, or `v` follows only a code ("US - United States"). Never "Nigeria" for
 * "Niger", "Female" for "Male", or "West Virginia" / "Equatorial Guinea" for "Virginia" / "Guinea".
 */
function boundaryMatch(o: string, v: string): boolean {
  if (!o || !v) return false;
  if (o.startsWith(v)) return o.length === v.length || !WORDCHAR.test(o[v.length]);
  if (v.length >= 4 && o.length >= 4 && v.startsWith(o)) return !WORDCHAR.test(v[o.length]);
  const at = v.length >= 3 ? o.indexOf(v) : -1;
  if (at <= 0 || WORDCHAR.test(o[at - 1]) || (at + v.length < o.length && WORDCHAR.test(o[at + v.length]))) return false;
  return CODE_LEAD.test(o.slice(0, at));
}


// ---------- saved answers ----------

const STOP = new Set(["the", "a", "an", "and", "or", "of", "to", "for", "in", "on", "at", "is", "are", "be", "you", "your", "we", "our", "us", "do", "does", "did", "what", "which", "how", "please", "this", "that", "with", "have", "has", "will", "would", "can", "if", "any", "about", "from", "as", "by", "it", "its", "role", "position", "job", "company", "here", "there"]);
const words = (s: string) => new Set(norm(s).replace(/[^\p{L}\p{N} ]/gu, " ").split(" ").filter((w) => w.length > 2 && !STOP.has(w)).map((w) => w.replace(/(ing|ed|s)$/, "")));

/** Similarity of two questions in 0..1 based on shared meaningful words. */
export function questionSimilarity(a: string, b: string): number {
  const A = words(a); const B = words(b);
  if (!A.size || !B.size) return 0;
  let shared = 0;
  for (const w of A) if (B.has(w)) shared += 1;
  return shared / Math.min(A.size, B.size) * (shared / Math.max(A.size, B.size)) ** 0.25;
}

/**
 * Best saved answer by meaning (see corrections.ts); 0.6 keeps lower-scored matches as unticked suggestions.
 * With a country context (countrySets.ts), the user's answer for the job's country wins over a generic one.
 */
export function findSavedAnswer(question: string, answers: SavedAnswer[], country?: CountryContext): { answer: SavedAnswer; score: number } | undefined {
  return country ? findAnswerWithCountry(answers, question, country, 0.6) : findByMeaning(answers, question, 0.6);
}

// ---------- mapping ----------

export function mapFields(fields: ScannedField[], profile: ResumeProfile, answers: SavedAnswer[] = [], country?: CountryContext): FieldMappingResponse & { candidates: AutofillCandidate[] } {
  const values = flattenProfile(profile);
  const missing = new Map<string, string>();
  const noOption = new Map<string, string>();
  const candidates: AutofillCandidate[] = [];

  for (const field of fields) {
    // Guarded questions (sensitive / EEO / declarations / opt-ins) and tick boxes are never suggested here: the
    // manual flow leaves them to the user, and Autopilot answers them only from saved answers / standing consents.
    if (isSensitiveField(field) || (field.qclass && field.qclass !== "normal") || field.kind === "checkbox") continue;
    const kind = kindOf(field);
    const question = field.question || field.label.split(" · ")[0];
    const base = { fieldId: field.id, label: question || field.label, inputType: field.inputType, required: field.required };

    const match = classifyField(field);
    if (match) {
      let value = values[match.key] ?? "";
      if (!value) { missing.set(field.id, PROFILE_FACT_LABELS[match.key] ?? match.key); }
      else {
        if (CHOICE_KINDS.includes(kind) && field.options?.length) {
          const option = matchOption(field.options, value, match.key);
          if (!option) { noOption.set(field.id, `${PROFILE_FACT_LABELS[match.key] ?? match.key} “${value}”`); continue; }
          value = option;
        } else if (match.key === "yearsExperience" && field.inputType === "number") value = String(Number(value));
        const confidence = match.confidence;
        candidates.push({
          ...base, value, confidence, source: "profile", factKey: match.key,
          selected: confidence >= 0.9 && !field.hasValue,
          reason: field.hasValue ? "Field already contains a value; choose explicitly to replace it" : `${match.reason} → your ${PROFILE_FACT_LABELS[match.key] ?? match.key}`,
        });
        continue;
      }
    }

    // Not a profile fact: try the user's saved answers.
    const viaIntent = field.intent && INTENT_QUESTION[field.intent] ? INTENT_QUESTION[field.intent] : undefined;
    const saved = (question ? findSavedAnswer(question, answers, country) : undefined) ?? (viaIntent ? findSavedAnswer(viaIntent, answers, country) : undefined);
    if (saved) {
      let value = saved.answer.answer;
      // A date picker ("Pick date…", dd/mm/yyyy) takes a date, not free text such as a notice period ("30 days").
      if (expectsDate(field) && !looksLikeDate(value)) { noOption.set(field.id, `saved answer “${value.slice(0, 40)}” (this field wants a date)`); continue; }
      if (CHOICE_KINDS.includes(kind) && field.options?.length) {
        const option = matchOption(field.options, value);
        if (!option) { noOption.set(field.id, `saved answer “${value.slice(0, 40)}”`); continue; }
        value = option;
      }
      const confidence = Math.min(0.95, 0.7 + saved.score * 0.25);
      missing.delete(field.id);
      candidates.push({
        ...base, value, confidence, source: "answer",
        selected: confidence >= 0.9 && !field.hasValue,
        reason: field.hasValue ? "Field already contains a value; choose explicitly to replace it" : `Saved answer to “${saved.answer.question}”`,
      });
    }
  }

  const matched = new Set(candidates.map((c) => c.fieldId));
  return {
    candidates,
    skipped: fields.filter((field) => !matched.has(field.id)).map((field) => ({
      fieldId: field.id,
      reason: isSensitiveField(field) || (field.qclass && field.qclass !== "normal") ? "Sensitive, legal, demographic, consent, or CAPTCHA field is excluded"
        : missing.has(field.id) ? `${MISSING_PREFIX}${missing.get(field.id)}`
        : noOption.has(field.id) ? `No choice on the page matches your ${noOption.get(field.id)}`
        : field.hasValue ? "Field already contains a value; not suggested for replacement"
        : "No confident match to a profile fact",
    })),
  };
}

const DATE_HINT = /\b(pick|select|choose|enter) (a )?date\b|\b(dd|mm)\s*[/.-]\s*(mm|dd)\b|\byyyy\b|\bmm\s*\/\s*yy/i;
/** The field asks for a calendar date (native date input, segmented date, or a date-picker placeholder). */
export function expectsDate(field: Pick<ScannedField, "inputType" | "dateFormat" | "placeholder">): boolean {
  return field.inputType === "date" || field.inputType === "datetime-local" || field.inputType === "month" || Boolean(field.dateFormat) || DATE_HINT.test(field.placeholder ?? "");
}
const MONTHS = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(st|nd|rd|th)?,?\s+\d{4}\b|\b\d{1,2}(st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?,?\s+\d{4}\b/i;
/** A value that is itself a date ("2027-01-15", "15/01/2027", "Jan 15, 2027"); "30 days" or "Immediately" is not. */
export function looksLikeDate(value: string): boolean {
  const v = value.trim();
  return /^\d{4}-\d{2}(-\d{2})?$/.test(v) || /^\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}$/.test(v) || /^\d{1,2}[/.-]\d{4}$/.test(v) || MONTHS.test(v);
}

export function fieldLabel(field: ScannedField): string {
  return field.question || field.label || field.autocomplete || field.name || "Unlabeled field";
}

// ---------- repeating sections (Work Experience / Education / Websites) ----------

/** Values for one entry of a repeating section, as RJF_FILL_ENTRIES takes them (see src/engine/repeaters.ts). */
export type RepeaterEntry = Partial<Record<"title" | "company" | "location" | "startDate" | "endDate" | "current" | "description" | "school" | "degree" | "field" | "gpa" | "url", string>>;

/** YYYY-MM (or YYYY) from a profile date; "" for Present / unknown. */
function entryDate(date?: string): string {
  const m = date?.match(/^(\d{4})(?:-(\d{2}))?/);
  return m ? (m[2] ? `${m[1]}-${m[2]}` : m[1]) : "";
}

/**
 * Entries for RJF_FILL_ENTRIES built from the profile, most recent first:
 *   { type: "RJF_FILL_ENTRIES", section: "experience" | "education" | "websites", entries }
 */
export function repeaterEntries(profile: ResumeProfile): { experience: RepeaterEntry[]; education: RepeaterEntry[]; websites: RepeaterEntry[] } {
  const recent = <T extends { startDate?: string; endDate?: string; current?: boolean }>(list: T[]) => [...list].sort((a, b) =>
    ((b.current || /present/i.test(b.endDate ?? "") ? 999999 : monthIndex(b.endDate) ?? monthIndex(b.startDate) ?? -1)
      - (a.current || /present/i.test(a.endDate ?? "") ? 999999 : monthIndex(a.endDate) ?? monthIndex(a.startDate) ?? -1)));
  const experience = recent(profile.experience).filter((e) => e.title || e.employer).map((e) => {
    const current = Boolean(e.current || /present/i.test(e.endDate ?? ""));
    return {
      title: e.title, company: e.employer, location: e.location ?? "", startDate: entryDate(e.startDate),
      endDate: current ? "" : entryDate(e.endDate), current: current ? "true" : "",
      description: e.bullets.map((b) => b.text.trim()).filter(Boolean).join("\n"),
    };
  });
  const education = recent(profile.education).filter((e) => e.institution).map((e) => ({
    school: e.institution, degree: e.degree ?? "", field: e.field ?? "",
    gpa: (e.details ?? "").match(/\b(?:c?gpa|grade point average)\s*[:\-]?\s*([\d.]+(?:\s*\/\s*[\d.]+)?)/i)?.[1] ?? "",
    startDate: entryDate(e.startDate), endDate: entryDate(e.endDate),
  }));
  const urls = [profile.contact.website ?? "", ...profile.contact.links.map((l) => l.url)].map((u) => u.trim()).filter(Boolean);
  const websites = [...new Set(urls)].map((url) => ({ url }));
  return { experience, education, websites };
}
