// Shared contracts. Mirrors docs/CONTRACTS.md exactly (field keys, descriptor, mapping, API shapes).

export const IDENTITY_KEYS = ["first_name", "last_name", "full_name", "email", "phone", "phone_country_code", "current_location", "city", "country", "linkedin_url", "github_url", "portfolio_url"] as const;
export const DOC_KEYS = ["resume_file", "cover_letter_file", "cover_letter_text"] as const;
export const WORK_KEYS = ["current_company", "current_title", "total_experience_years", "skills", "notice_period_days", "current_ctc_lpa", "expected_ctc_lpa", "willing_to_relocate", "date_available", "preferred_location"] as const;
export const EDUCATION_KEYS = ["education_degree", "education_school", "graduation_year"] as const;
export const FREE_TEXT_KEYS = ["why_company", "why_role", "about_you", "additional_info", "how_did_you_hear"] as const;
export const SENSITIVE_KEYS = ["work_authorization", "requires_sponsorship", "gender", "race_ethnicity", "veteran_status", "disability_status", "criminal_record", "legal_declaration", "privacy_consent", "age_over_18"] as const;

export type SensitiveKey = (typeof SENSITIVE_KEYS)[number];
export type FieldKey =
  | (typeof IDENTITY_KEYS)[number]
  | (typeof DOC_KEYS)[number]
  | (typeof WORK_KEYS)[number]
  | (typeof EDUCATION_KEYS)[number]
  | (typeof FREE_TEXT_KEYS)[number]
  | SensitiveKey
  | "unknown";

export const ALL_FIELD_KEYS: readonly FieldKey[] = [...IDENTITY_KEYS, ...DOC_KEYS, ...WORK_KEYS, ...EDUCATION_KEYS, ...FREE_TEXT_KEYS, ...SENSITIVE_KEYS, "unknown"];

const SENSITIVE_SET: ReadonlySet<string> = new Set(SENSITIVE_KEYS);
export const isSensitiveKey = (key: string): key is SensitiveKey => SENSITIVE_SET.has(key);
const FREE_TEXT_SET: ReadonlySet<string> = new Set(FREE_TEXT_KEYS);
export const isFreeTextKey = (key: string): boolean => FREE_TEXT_SET.has(key);

export type HtmlType = "text" | "email" | "tel" | "url" | "number" | "textarea" | "select" | "radio" | "checkbox" | "combobox" | "file" | "date";

export interface FieldDescriptor {
  field_id: string;
  label: string;
  name: string;
  html_type: HtmlType;
  required: boolean;
  options: string[];
  maxlength: number | null;
  placeholder: string;
  section: string;
}

export type MappingSource = "profile" | "explicit" | "rule" | "template" | "llm" | "none";
export type MappingValue = string | string[] | boolean | null;

export interface Mapping {
  field_id: string;
  key: FieldKey;
  value: MappingValue;
  source: MappingSource;
  confidence: number;
  needs_review: boolean;
  reason: string;
}

export interface EducationEntry { degree: string; school: string; graduation_year: number | string | null }

export interface CandidateProfile {
  full_name: string;
  first_name: string;
  last_name: string;
  email: string;
  phone: string;
  current_location: string;
  city: string;
  country: string;
  preferred_locations: string[];
  linkedin_url: string;
  github_url: string;
  portfolio_url: string;
  current_company: string;
  current_title: string;
  total_experience_years: number;
  skills: string[];
  /** Optional per-skill experience, e.g. {"python": 3}. Without it, per-skill year questions are left for review. */
  skill_years?: Record<string, number>;
  target_roles: string[];
  education: EducationEntry[];
  current_ctc_lpa: number | null;
  expected_ctc_lpa: string | null;
  notice_period_days: number | null;
  willing_to_relocate: boolean | null;
  summary: string;
  explicit_answers: Partial<Record<SensitiveKey, string>>;
}

export type Platform = "greenhouse" | "lever" | "workday" | "icims" | "linkedin" | "naukri" | "generic";

export interface JobInfo { title: string; company: string; location: string; description: string; url: string }

export interface DetectResult { platform: Platform; isJobPage: boolean; isApplicationForm: boolean; job: JobInfo }

export interface FileSpec { name: string; type: string; base64: string }
export type FilesInput = Record<string, FileSpec>;

export interface FillResult { filled: string[]; skipped: Array<{ field_id: string; reason: string }> }

export type IssueSeverity = "error" | "warning";
export interface ValidationIssue { field_id: string; code: string; message: string; severity: IssueSeverity }
export interface ValidationResult { ok: boolean; issues: ValidationIssue[] }

export interface StepResult { moved: boolean; step: number }
export interface SubmitResult { submitted: boolean; verified: boolean; reason: string }

export type ApplicationStatus = "draft" | "filled" | "approved" | "submitted" | "unverified" | "failed" | "withdrawn";

export interface Application {
  id: string;
  job_url: string;
  company: string;
  title: string;
  platform: string;
  form_fingerprint: string;
  status: ApplicationStatus;
  approved_at: string | null;
  created_at?: string;
}

export interface MatchResult { score: number; matched: string[]; missing: string[] }
