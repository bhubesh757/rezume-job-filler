// Synthetic data shared by the QA regression tests. Every name, address and number here is fictional.
import type { ResumeProfile } from "@rezume/contracts";
import type { ScannedField } from "../features/autofill/chrome-api.ts";

export function qaProfile(patch: Partial<ResumeProfile> = {}): ResumeProfile {
  return {
    schemaVersion: 1,
    id: "qa-profile",
    updatedAt: "2026-11-01T00:00:00.000Z",
    contact: {
      fullName: "Riley Ann Quinn",
      email: "riley.quinn@example.test",
      phone: "+1 555 010 0199",
      location: "Portland, OR, United States",
      website: "https://riley.example.test",
      links: [
        { label: "LinkedIn", url: "https://www.linkedin.com/in/riley-quinn-example" },
        { label: "GitHub", url: "https://github.com/riley-quinn-example" },
      ],
    },
    headline: "Platform Engineer",
    summary: { id: "sum", sourceType: "user", confidence: "high", text: "Platform engineer who builds reliable data services.", sourceFactIds: [] },
    skills: [
      { id: "sk1", sourceType: "user", confidence: "high", name: "Go" },
      { id: "sk2", sourceType: "user", confidence: "high", name: "Kubernetes" },
    ],
    experience: [
      { id: "ex1", title: "Staff Engineer", employer: "Northwind Labs", startDate: "2020-02", current: true, bullets: [] },
    ],
    education: [
      { id: "ed1", institution: "Riverbend University", degree: "Bachelor of Science", field: "Computer Science", startDate: "2014-09", endDate: "2018-05", details: "GPA: 3.7/4.0" },
    ],
    certifications: [{ id: "ce1", sourceType: "user", confidence: "high", name: "CKA" }],
    projects: [{ id: "pr1", sourceType: "user", confidence: "high", name: "Ledger sync", details: "Kafka pipeline" }],
    customSections: [],
    ...patch,
  };
}

/** A scanned field with sensible defaults; `patch` supplies the label, type and anything else under test. */
export function sf(patch: Partial<ScannedField> & { id: string; label: string }): ScannedField {
  return { inputType: "text", required: false, hasValue: false, ...patch } as ScannedField;
}
