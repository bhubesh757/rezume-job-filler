// Field labels as real application forms word them: each must map to the right profile key, however it is written.
import { describe, expect, it } from "vitest";
import { FieldClassifier } from "../src/core/FieldClassifier";
import { LocalFieldMapper } from "../src/core/LocalFieldMapper";
import { isSensitiveKey } from "../src/shared/types";
import { asha, field } from "./helpers";

const LABELS: Record<string, string[]> = {
  first_name: ["First name", "First Name", "Given name", "Forename", "Legal first name"],
  last_name: ["Last name", "Surname", "Family name", "Legal last name"],
  full_name: ["Full name", "Your name", "Name", "Candidate name", "Applicant name"],
  email: ["Email", "E-mail address", "Email address", "Your email"],
  phone: ["Phone", "Mobile number", "Contact number", "Telephone", "WhatsApp number"],
  linkedin_url: ["LinkedIn", "LinkedIn profile", "LinkedIn URL"],
  github_url: ["GitHub", "GitHub profile", "Git Hub URL"],
  portfolio_url: ["Portfolio", "Personal website", "Website", "Blog"],
  current_company: ["Current company", "Current employer", "Company name", "Present organisation"],
  current_title: ["Current title", "Job title", "Designation", "Current role"],
  total_experience_years: ["Total experience", "Years of experience", "How many years", "Relevant work experience"],
  notice_period_days: ["Notice period", "How soon can you join", "Notice period (in days)"],
  expected_ctc_lpa: ["Expected CTC", "Salary expectations", "Desired salary", "Expected compensation"],
  current_ctc_lpa: ["Current CTC", "Current salary", "Annual CTC"],
  city: ["City", "Town"],
  country: ["Country"],
  current_location: ["Current location", "Location", "Where are you based", "Place of residence"],
  preferred_location: ["Preferred location", "Location preference", "Preferred work location"],
  willing_to_relocate: ["Are you willing to relocate?", "Open to relocation"],
  skills: ["Skills", "Key skills", "Tech stack", "Technologies"],
  education_degree: ["Degree", "Highest qualification", "Education level"],
  education_school: ["School", "University", "College name", "Institute"],
  graduation_year: ["Graduation year", "Year of passing", "Year of graduation"],
  work_authorization: ["Are you legally authorized to work?", "Work authorization", "Do you have the right to work?"],
  requires_sponsorship: ["Will you require visa sponsorship?", "Do you need sponsorship?"],
  gender: ["Gender", "Pronouns"],
  race_ethnicity: ["Race", "Ethnicity", "Are you Hispanic or Latino?"],
  veteran_status: ["Veteran status", "Are you a protected veteran?"],
  disability_status: ["Disability status", "Do you have a disability?"],
  criminal_record: ["Have you ever been convicted of a felony?", "Criminal record"],
  age_over_18: ["Are you over 18?", "Are you at least 18 years of age?"],
  privacy_consent: ["I agree to the privacy policy", "I consent to the processing of my data"],
  why_company: ["Why do you want to work here?", "Why join us?"],
  why_role: ["Why this role?", "Why are you interested in this position?"],
  cover_letter_text: ["Cover letter", "Motivation letter"],
  about_you: ["Tell us about yourself", "Describe yourself"],
  how_did_you_hear: ["How did you hear about us?", "Referral source"],
  date_available: ["Start date", "When can you start?", "Date of joining"],
};

const STYLES: Array<[string, (s: string) => string]> = [
  ["as written", (s) => s],
  ["marked required", (s) => `${s} *`],
  ["upper case", (s) => s.toUpperCase()],
  ["padded", (s) => `  ${s.replace(/ /g, "  ")}  `],
];

const cases = Object.entries(LABELS).flatMap(([key, labels]) => labels.flatMap((l) => STYLES.map(([style, write]) => [key, l, style, write(l)] as const)));
const classifier = new FieldClassifier();

describe("form labels", () => {
  it.each(cases)("%s: '%s' (%s)", (key, _label, _style, written) => {
    expect(classifier.classify(field({ label: written })).key).toBe(key);
  });
});

describe("sensitive questions are never guessed", () => {
  const sensitive = Object.entries(LABELS).filter(([k]) => isSensitiveKey(k as never)).flatMap(([, labels]) => labels);
  it.each(sensitive)("'%s' stays empty without your own saved answer", (label) => {
    const [mapping] = new LocalFieldMapper().map([field({ field_id: "s", label })], asha({ explicit_answers: {} }));
    expect(mapping!.value).toBeNull();
  });
});
