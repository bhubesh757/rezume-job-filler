// LocalFieldMapper: rules-only mapper (offline / no backend). Profile values only; SENSITIVE keys only from
// profile.explicit_answers; free-text answers are never invented here (left empty + needs_review).
import type { CandidateProfile, FieldDescriptor, FieldKey, Mapping, MappingSource, MappingValue } from "../shared/types";
import { isSensitiveKey } from "../shared/types";
import { FieldClassifier } from "./FieldClassifier";
import { closestOption, truthy, unitFor } from "./options";
import { dialCode, dialOption } from "./dialCodes";

export const REVIEW_THRESHOLD = 0.75;

export function needsReview(m: Pick<Mapping, "confidence" | "source" | "key">): boolean {
  return m.confidence < REVIEW_THRESHOLD || m.source === "llm" || m.source === "none" || (isSensitiveKey(m.key) && m.source !== "explicit");
}

interface Raw { value: MappingValue | number; source: MappingSource; certainty: number; reason?: string }

const CHOICE_TYPES = new Set(["select", "radio", "combobox"]);

export class LocalFieldMapper {
  constructor(private readonly classifier: FieldClassifier = new FieldClassifier(), private readonly today: () => Date = () => new Date()) {}

  map(fields: FieldDescriptor[], profile: CandidateProfile, hints: Readonly<Record<string, FieldKey>> = {}): Mapping[] {
    return fields.map((f) => this.mapOne(f, profile, hints));
  }

  mapOne(field: FieldDescriptor, profile: CandidateProfile, hints: Readonly<Record<string, FieldKey>> = {}): Mapping {
    const cls = this.classifier.classify(field, hints);
    const raw = this.valueFor(cls.key, field, profile);
    let value: MappingValue = raw.value === null || raw.value === undefined ? null : typeof raw.value === "number" ? String(raw.value) : raw.value;
    let certainty = raw.certainty;
    let reason = raw.reason ?? cls.reason;

    if (value !== null && value !== "") {
      const shaped = this.shape(field, cls.key, value, raw.value);
      value = shaped.value;
      certainty = Math.min(certainty, shaped.certainty);
      if (shaped.note) reason = `${reason}; ${shaped.note}`;
    } else value = null;

    const source: MappingSource = value === null ? "none" : raw.source;
    const confidence = value === null ? 0 : round(Math.min(cls.confidence, certainty));
    const mapping: Mapping = { field_id: field.field_id, key: cls.key, value, source, confidence, needs_review: false, reason };
    mapping.needs_review = needsReview(mapping);
    return mapping;
  }

  /** Raw value for a key from the profile. */
  private valueFor(key: FieldKey, field: FieldDescriptor, p: CandidateProfile): Raw {
    const prof = (value: MappingValue | number | undefined | null, certainty = 1, reason?: string): Raw =>
      value === undefined || value === null || value === "" || (Array.isArray(value) && !value.length) ? { value: null, source: "none", certainty: 0, reason: reason ?? "not in profile" } : { value, source: "profile", certainty, reason };
    const rule = (value: MappingValue | undefined, certainty: number, reason: string): Raw => (value ? { value, source: "rule", certainty, reason } : { value: null, source: "none", certainty: 0, reason: "not in profile" });
    const parts = (p.full_name ?? "").trim().split(/\s+/).filter(Boolean);
    const edu = p.education?.[0];

    if (isSensitiveKey(key)) {
      const answer = p.explicit_answers?.[key];
      return answer !== undefined && answer !== null && String(answer).trim() !== ""
        ? { value: String(answer), source: "explicit", certainty: 1, reason: "explicit answer from profile" }
        : { value: null, source: "none", certainty: 0, reason: "sensitive question: never guessed; answer it yourself or add an explicit answer" };
    }
    switch (key) {
      case "first_name": return p.first_name ? prof(p.first_name) : rule(parts[0], 0.85, "first word of full name");
      case "last_name": return p.last_name ? prof(p.last_name) : rule(parts.length > 1 ? parts[parts.length - 1] : undefined, 0.85, "last word of full name");
      case "full_name": return p.full_name ? prof(p.full_name) : rule([p.first_name, p.last_name].filter(Boolean).join(" "), 0.95, "first + last name");
      case "email": return prof(p.email);
      case "phone": return prof(p.phone);
      case "phone_country_code": {
        const code = dialCode(p.country ?? "", p.phone ?? "");
        if (!code) return { value: null, source: "none", certainty: 0, reason: "no dialling code known for the profile's country" };
        if (CHOICE_TYPES.has(field.html_type) && field.options.length) {
          const i = dialOption(field.options, code, p.country ?? "");
          return i >= 0 ? { value: field.options[i], source: "rule", certainty: 0.95, reason: `+${code} from profile country` } : { value: null, source: "none", certainty: 0, reason: `no option for +${code}` };
        }
        return { value: `+${code}`, source: "rule", certainty: 0.9, reason: `+${code} from profile country` };
      }
      case "current_location": return p.current_location ? prof(p.current_location) : rule([p.city, p.country].filter(Boolean).join(", "), 0.9, "city + country");
      case "city": return p.city ? prof(p.city) : rule(p.current_location?.split(",")[0]?.trim(), 0.8, "from current location");
      case "country": return prof(p.country);
      case "linkedin_url": return prof(p.linkedin_url);
      case "github_url": return prof(p.github_url);
      case "portfolio_url": return prof(p.portfolio_url);
      case "current_company": return prof(p.current_company);
      case "current_title": return prof(p.current_title);
      case "total_experience_years": {
        // "How many years of experience do you have with Python?" asks about one skill: never derived from the total.
        const skill = skillOfQuestion(field.label);
        if (skill) {
          const own = skillYears(p.skill_years, skill);
          return own === undefined
            ? { value: null, source: "none", certainty: 0, reason: `years with ${skill}: not guessed from total experience; answer it yourself or add skill_years to your profile` }
            : prof(own, 1, `your years with ${skill}`);
        }
        const years = p.total_experience_years;
        if (years === null || years === undefined) return prof(null);
        // Split pickers ("Total experience: [years] [months]"): whole years in one box, the remaining 0-11 months in the
        // other. Both come from the same total month count, so 3.96 years is 4 years + 0 months, never 3 + 12.
        const totalMonths = Math.round(years * 12);
        const whole = Math.floor(totalMonths / 12);
        const rest = totalMonths % 12;
        const own = `${field.name} ${field.field_id}`;
        const shown = `${field.label} ${field.placeholder} ${field.options.slice(0, 3).join(" ")}`;
        const monthsBox = /month/i.test(own) ? !/year/i.test(own) : !/year/i.test(own) && /month/i.test(shown) && !/year/i.test(shown);
        // With options, pass the months in years so "6 Months" ranges compare in one unit; else the month count.
        if (monthsBox) return prof(field.options.length ? rest / 12 : rest, 1, "months part of total experience");
        return prof(/year/i.test(own) ? whole : years);
      }
      case "skills": return prof(field.html_type === "checkbox" && field.options.length ? p.skills : (p.skills ?? []).join(", "));
      case "notice_period_days": return prof(p.notice_period_days ?? null);
      case "current_ctc_lpa": return prof(p.current_ctc_lpa ?? null);
      case "expected_ctc_lpa": return prof(p.expected_ctc_lpa ?? null);
      case "willing_to_relocate": return p.willing_to_relocate === null || p.willing_to_relocate === undefined ? prof(null) : prof(p.willing_to_relocate);
      case "date_available": {
        if (p.notice_period_days === null || p.notice_period_days === undefined) return prof(null);
        const d = new Date(this.today().getTime() + p.notice_period_days * 86400000);
        return rule(d.toISOString().slice(0, 10), 0.7, "today + notice period");
      }
      case "preferred_location": return prof(p.preferred_locations?.length ? (field.html_type === "checkbox" && field.options.length ? p.preferred_locations : p.preferred_locations[0]) : null);
      case "education_degree": return prof(edu?.degree);
      case "education_school": return prof(edu?.school);
      case "graduation_year": return prof(edu?.graduation_year === null || edu?.graduation_year === undefined ? null : String(edu.graduation_year));
      case "about_you": return prof(p.summary, 0.7, "profile summary (review before sending)");
      case "resume_file":
      case "cover_letter_file": return { value: null, source: "none", certainty: 0, reason: "attach the file from your library" };
      case "cover_letter_text":
      case "why_company":
      case "why_role":
      case "additional_info":
      case "how_did_you_hear": return { value: null, source: "none", certainty: 0, reason: "free-text answer: write it or generate it with the backend" };
      default: return { value: null, source: "none", certainty: 0, reason: "unknown field" };
    }
  }

  /** Fits a value to the field's type: an option for choices, a boolean for a single checkbox, maxlength for text. */
  private shape(field: FieldDescriptor, key: FieldKey, value: MappingValue, raw: Raw["value"]): { value: MappingValue; certainty: number; note?: string } {
    if (field.html_type === "checkbox") {
      if (field.options.length) {
        const wanted = Array.isArray(value) ? value : [String(value)];
        const picks = wanted.map((w) => closestOption(field.options, w)).filter((x): x is NonNullable<typeof x> => Boolean(x));
        const texts = [...new Set(picks.map((p) => p.text))];
        return texts.length ? { value: texts, certainty: 0.9 } : { value: null, certainty: 0, note: "no option matches" };
      }
      const t = typeof raw === "boolean" ? raw : truthy(String(value));
      return t === undefined ? { value: null, certainty: 0, note: "not a yes/no answer" } : { value: t, certainty: 1 };
    }
    if (CHOICE_TYPES.has(field.html_type) && field.options.length) {
      const v = typeof raw === "boolean" ? raw : Array.isArray(value) ? value[0] : String(value);
      const pick = closestOption(field.options, typeof raw === "number" ? raw : v, unitFor(key));
      if (!pick) return { value: typeof v === "boolean" ? (v ? "Yes" : "No") : v, certainty: 0.5, note: "no option matches exactly" };
      return { value: pick.text, certainty: pick.exact ? 1 : 0.85 };
    }
    if (typeof value === "boolean") return { value: value ? "Yes" : "No", certainty: 0.95 };
    const text = Array.isArray(value) ? value.join(", ") : String(value ?? "");
    value = text;
    if (field.maxlength && text.length > field.maxlength) return { value: text.slice(0, field.maxlength), certainty: 0.6, note: `trimmed to ${field.maxlength} characters` };
    if (field.html_type === "number") {
      const n = Number(String(value).replace(/[^\d.]/g, ""));
      return Number.isFinite(n) && String(value).match(/\d/) ? { value: String(n), certainty: 1 } : { value: null, certainty: 0, note: "not a number" };
    }
    return { value, certainty: 1 };
  }
}

/** The skill a years-of-experience question is about ("... experience do you have with Python?" -> "Python"), if any. */
export function skillOfQuestion(label: string): string | undefined {
  if (/\b(total|overall|professional|industry|work(ing)? life|career)\b(?!.*\b(with|using)\b)/i.test(label)) return undefined;
  const m = label.match(/\b(?:experience|exp|years?)\b[^?]*?\b(?:with|in|using|of using|on|working with|working on)\s+([^?()]+?)\s*[?:.*]*$/i);
  const skill = m?.[1]?.trim().replace(/^(the|a|an)\s+/i, "");
  if (!skill || /^(years?|yrs|months?|numbers?|total|overall|(this|a|the|similar|relevant|related) (role|field|position|domain|industry|roles?)|industry|it|general)\b/i.test(skill)) return undefined;
  return skill;
}

function skillYears(table: Record<string, number> | undefined, skill: string): number | undefined {
  if (!table) return undefined;
  const want = skill.toLowerCase().replace(/[^a-z0-9+#.]/g, "");
  for (const [name, years] of Object.entries(table)) {
    if (typeof years === "number" && Number.isFinite(years) && name.toLowerCase().replace(/[^a-z0-9+#.]/g, "") === want) return years;
  }
  return undefined;
}

function round(n: number): number { return Math.round(n * 100) / 100; }
