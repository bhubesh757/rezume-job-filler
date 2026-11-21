import type { FieldDescriptor, FieldMappingResponse, ResumeProfile } from "@rezume/contracts";

export interface ScannedField extends FieldDescriptor {
  hasValue: boolean;
}

export interface FillItem {
  fieldId: string;
  value: string;
}

export interface FillResult {
  fieldId: string;
  ok: boolean;
  reason?: string;
}

export interface AutofillMessenger {
  sendMessage(message: Record<string, unknown>): Promise<unknown>;
}

export function extensionRuntime(): AutofillMessenger | undefined {
  return (globalThis as typeof globalThis & { chrome?: { runtime?: AutofillMessenger } }).chrome?.runtime;
}

export function isScanResponse(value: unknown): value is { ok: true; fields: ScannedField[]; pageTitle?: string } {
  if (!value || typeof value !== "object") return false;
  const result = value as { ok?: unknown; fields?: unknown };
  return result.ok === true && Array.isArray(result.fields);
}

export function flattenProfile(profile: ResumeProfile): Record<string, string> {
  const newest = [...profile.experience].reverse().find((item) => item.employer || item.title);
  const links = profile.contact.links;
  const linkedin = links.find((link) => /linkedin/i.test(`${link.label} ${link.url}`))?.url;
  const github = links.find((link) => /github/i.test(`${link.label} ${link.url}`))?.url;
  const fullName = profile.contact.fullName.trim();
  const nameParts = fullName.split(/\s+/).filter(Boolean);
  return {
    fullName,
    firstName: nameParts[0] ?? "",
    lastName: nameParts.length > 1 ? nameParts.slice(1).join(" ") : "",
    email: profile.contact.email ?? "",
    phone: profile.contact.phone ?? "",
    location: profile.contact.location ?? "",
    website: profile.contact.website ?? "",
    linkedin: linkedin ?? "",
    github: github ?? "",
    headline: profile.headline ?? "",
    currentTitle: newest?.title ?? "",
    currentEmployer: newest?.employer ?? "",
  };
}

const SENSITIVE = /password|passwd|passcode|ssn|social.?security|national.?id|passport|government.?id|tax.?id|credit.?card|payment|bank.?account|routing.?number|race|ethnic|gender|sexual.?orientation|disabilit|veteran|military|religion|date.?of.?birth|birth.?date|\bage\b|citizenship|visa|work.?authori[sz]ation|sponsor(ship)?|criminal|conviction|background.?check|demographic|consent|captcha|recaptcha|hcaptcha|agree|affirm|legal.?name|terms.?and.?conditions|privacy.?policy/i;

export function isSensitiveField(field: FieldDescriptor): boolean {
  const signals = [field.label, field.name, field.id, field.placeholder, field.autocomplete, field.inputType]
    .filter(Boolean)
    .join(" ");
  return SENSITIVE.test(signals);
}

const PROFILE_MAPPINGS: Array<{ key: string; test: RegExp; confidence: number; reason: string }> = [
  { key: "email", test: /(?:e-?mail|email_address)/i, confidence: 0.99, reason: "Email label or autocomplete match" },
  { key: "phone", test: /(?:phone|mobile|telephone|tel)/i, confidence: 0.97, reason: "Phone label match" },
  { key: "firstName", test: /(?:first.?name|given.?name|fname)/i, confidence: 0.97, reason: "First-name label match" },
  { key: "lastName", test: /(?:last.?name|family.?name|surname|lname)/i, confidence: 0.97, reason: "Last-name label match" },
  { key: "linkedin", test: /linkedin/i, confidence: 0.98, reason: "LinkedIn profile label match" },
  { key: "github", test: /github/i, confidence: 0.95, reason: "GitHub profile label match" },
  { key: "website", test: /(?:website|portfolio|personal.?site|personal.?url)/i, confidence: 0.86, reason: "Personal website label match" },
  { key: "currentTitle", test: /(?:current.?title|current.?role|job.?title|professional.?title)/i, confidence: 0.8, reason: "Current title label match" },
  { key: "currentEmployer", test: /(?:current.?employer|current.?company|present.?employer|present.?company|current.?organization)/i, confidence: 0.78, reason: "Current employer label match" },
  { key: "fullName", test: /(?:full.?name|your.?name|applicant.?name|candidate.?name|\bname\b)/i, confidence: 0.9, reason: "Name label match" },
  { key: "location", test: /(?:city|location|current.?location)/i, confidence: 0.68, reason: "Location label match; confirm before filling" },
];

export const PROFILE_FACT_LABELS: Record<string, string> = {
  fullName: "full name", firstName: "first name", lastName: "last name", email: "email", phone: "phone",
  location: "location", website: "website", linkedin: "LinkedIn URL", github: "GitHub URL", headline: "headline",
  currentTitle: "current job title", currentEmployer: "current employer",
};
export const MISSING_PREFIX = "Missing from your profile: ";

export function mapFields(fields: ScannedField[], profile: ResumeProfile): FieldMappingResponse {
  const values = flattenProfile(profile);
  const missing = new Map<string, string>();
  const candidates = fields.flatMap((field) => {
    if (isSensitiveField(field)) return [];
    const haystack = `${field.autocomplete ?? ""} ${field.label} ${field.name ?? ""} ${field.id} ${field.placeholder ?? ""}`;
    const companyContext = /(?:company|employer|organization|business)/i.test(haystack);
    const match = PROFILE_MAPPINGS.find((entry) => entry.test.test(haystack) && (entry.key !== "fullName" || !companyContext));
    if (!match) return [];
    const value = values[match.key] ?? "";
    if (!value) {
      missing.set(field.id, PROFILE_FACT_LABELS[match.key] ?? match.key);
      return [];
    }
    const confidence = field.autocomplete?.toLowerCase() === match.key.toLowerCase() ? Math.min(0.99, match.confidence + 0.03) : match.confidence;
    const compatible = field.inputType === "email" ? match.key === "email" : field.inputType === "tel" ? match.key === "phone" : true;
    if (!compatible) return [];
    return [{
      fieldId: field.id,
      label: field.label,
      inputType: field.inputType,
      required: field.required,
      value,
      selected: confidence >= 0.9 && !field.hasValue,
      confidence,
      reason: field.hasValue ? "Field already contains a value; choose explicitly to replace it" : match.reason,
    }];
  });
  const matched = new Set(candidates.map((item) => item.fieldId));
  return {
    candidates,
    skipped: fields.filter((field) => !matched.has(field.id)).map((field) => ({
      fieldId: field.id,
      reason: isSensitiveField(field) ? "Sensitive, legal, demographic, consent, or CAPTCHA field is excluded"
        : missing.has(field.id) ? `${MISSING_PREFIX}${missing.get(field.id)}`
        : field.hasValue ? "Field already contains a value; not suggested for replacement"
        : "No confident match to a profile fact",
    })),
  };
}

export function fieldLabel(field: ScannedField): string {
  return field.label || field.autocomplete || field.name || "Unlabeled field";
}

