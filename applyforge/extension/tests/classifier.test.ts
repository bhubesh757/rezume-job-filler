import { describe, expect, it } from "vitest";
import { FieldClassifier, humanizeName } from "../src/core/FieldClassifier";
import { GreenhouseAdapter } from "../src/adapters/greenhouse";
import { LeverAdapter } from "../src/adapters/lever";
import { WorkdayAdapter } from "../src/adapters/workday";
import type { FieldKey, HtmlType } from "../src/shared/types";
import { field } from "./helpers";

const c = new FieldClassifier();

const LABELS: Array<[string, FieldKey, HtmlType?]> = [
  ["First Name", "first_name"], ["Given name", "first_name"], ["Last Name", "last_name"], ["Surname", "last_name"], ["Family name", "last_name"],
  ["Full Name", "full_name"], ["Name", "full_name"], ["Your name", "full_name"], ["Legal name", "full_name"],
  ["Email", "email"], ["E-mail address", "email"], ["Email Address *", "email"],
  ["Phone", "phone"], ["Mobile Number", "phone"], ["Contact number", "phone"], ["WhatsApp number", "phone"],
  ["Current Location", "current_location"], ["Location", "current_location"], ["Where are you currently based?", "current_location"],
  ["City", "city"], ["Current City", "city"], ["Country", "country"],
  ["LinkedIn Profile", "linkedin_url"], ["LinkedIn URL", "linkedin_url"], ["GitHub", "github_url"], ["Portfolio", "portfolio_url"], ["Personal website", "portfolio_url"],
  ["Resume/CV", "resume_file", "file"], ["Cover Letter", "cover_letter_file", "file"], ["Cover letter", "cover_letter_text", "textarea"],
  ["Current Company", "current_company"], ["Company name", "current_company"], ["Current employer", "current_company"],
  ["Current Job Title", "current_title"], ["Designation", "current_title"],
  ["Total Experience (in years)", "total_experience_years"], ["Years of experience", "total_experience_years"], ["How many years of experience do you have with Python?", "total_experience_years"],
  ["Key Skills", "skills"], ["Notice Period", "notice_period_days"], ["Notice period (in days)", "notice_period_days"], ["How soon can you join?", "notice_period_days"],
  ["Current CTC (in LPA)", "current_ctc_lpa"], ["Current annual salary", "current_ctc_lpa"], ["Expected CTC (LPA)", "expected_ctc_lpa"], ["Salary expectations", "expected_ctc_lpa"], ["ECTC", "expected_ctc_lpa"],
  ["Are you willing to relocate?", "willing_to_relocate"], ["Earliest start date", "date_available"], ["When can you start?", "date_available"],
  ["Preferred work location", "preferred_location"], ["Highest Degree", "education_degree"], ["University", "education_school"], ["College / Institute", "education_school"],
  ["Year of passing", "graduation_year"], ["Graduation Year", "graduation_year"],
  ["Why do you want to work at Example Corp?", "why_company"], ["Why this role?", "why_role"], ["Tell us about yourself", "about_you"],
  ["Additional information", "additional_info"], ["How did you hear about us?", "how_did_you_hear"],
  ["Are you legally authorized to work in India?", "work_authorization"], ["Will you now or in the future require visa sponsorship?", "requires_sponsorship"],
  ["Gender", "gender"], ["Race / Ethnicity", "race_ethnicity"], ["Veteran status", "veteran_status"], ["Do you have a disability?", "disability_status"],
  ["Have you ever been convicted of a criminal offense?", "criminal_record"], ["I hereby declare that the information provided is true", "legal_declaration"],
  ["I agree to the privacy policy", "privacy_consent"], ["Are you at least 18 years of age?", "age_over_18"],
];

describe("FieldClassifier labels", () => {
  it("has at least 60 synthetic labels", () => { expect(LABELS.length).toBeGreaterThanOrEqual(60); });
  it.each(LABELS)("%s -> %s", (label, key, html_type) => {
    const r = c.classify(field({ label, html_type: html_type ?? "text" }));
    expect(r.key).toBe(key);
    expect(r.confidence).toBeGreaterThan(0.7);
  });
});

describe("FieldClassifier names, hints and fallbacks", () => {
  it("humanizes names", () => {
    expect(humanizeName("currentCTC")).toBe("current ctc");
    expect(humanizeName("job_application[first_name]")).toBe("job application first name");
    expect(humanizeName("urls[LinkedIn]")).toBe("urls linked in");
  });
  it("uses the name when the label is empty", () => {
    expect(c.classify(field({ label: "", name: "expectedCtc" })).key).toBe("expected_ctc_lpa");
    expect(c.classify(field({ label: "", name: "notice_period" })).key).toBe("notice_period_days");
  });
  it("uses the placeholder last", () => {
    const r = c.classify(field({ label: "", placeholder: "you@example.com" }));
    expect(r.key).toBe("unknown");
    expect(c.classify(field({ label: "", placeholder: "Your e-mail" })).key).toBe("email");
  });
  it("Greenhouse id hints win", () => {
    const r = c.classify(field({ label: "Prénom", field_id: "first_name" }), new GreenhouseAdapter().fieldHints);
    expect(r).toMatchObject({ key: "first_name", confidence: 0.97 });
  });
  it("Lever urls[LinkedIn] hint", () => {
    expect(c.classify(field({ label: "", name: "urls[LinkedIn]" }), new LeverAdapter().fieldHints).key).toBe("linkedin_url");
    expect(c.classify(field({ label: "Full name", name: "name" }), new LeverAdapter().fieldHints).key).toBe("full_name");
  });
  it("Workday data-automation-id hint", () => {
    expect(c.classify(field({ label: "Given Name(s)", name: "legalNameSection_firstName" }), new WorkdayAdapter().fieldHints).key).toBe("first_name");
  });
  it("unknown when nothing matches", () => {
    expect(c.classify(field({ label: "Favourite colour" }))).toMatchObject({ key: "unknown", confidence: 0 });
  });
  it("an unlabelled upload is assumed to be a resume with low confidence", () => {
    expect(c.classify(field({ label: "", html_type: "file" }))).toMatchObject({ key: "resume_file", confidence: 0.7 });
    expect(c.classify(field({ label: "Transcript", html_type: "file" })).key).toBe("unknown");
  });
  it("very long labels get lower confidence", () => {
    const r = c.classify(field({ label: `${"Please read carefully. ".repeat(8)}What is your notice period?` }));
    expect(r.key).toBe("notice_period_days");
    expect(r.confidence).toBeLessThan(0.9);
  });
});
