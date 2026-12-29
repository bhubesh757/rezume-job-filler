// Synthetic test data only (no real person). "Asha Verma" is a made-up candidate.
import type { CandidateProfile, FieldDescriptor } from "../src/shared/types";

export function asha(overrides: Partial<CandidateProfile> = {}): CandidateProfile {
  return {
    full_name: "Asha Verma", first_name: "Asha", last_name: "Verma", email: "asha@example.test", phone: "+91 90000 00001",
    current_location: "Bengaluru, India", city: "Bengaluru", country: "India", preferred_locations: ["Bengaluru", "Pune"],
    linkedin_url: "https://www.linkedin.com/in/asha-verma-test", github_url: "https://github.com/asha-verma-test", portfolio_url: "https://asha.example.test",
    current_company: "Example Systems", current_title: "Software Engineer", total_experience_years: 3,
    skills: ["Python", "TypeScript", "React", "SQL"], target_roles: ["Backend Engineer"],
    education: [{ degree: "B.Tech Computer Science", school: "Example Institute of Technology", graduation_year: 2021 }],
    current_ctc_lpa: 12, expected_ctc_lpa: "18", notice_period_days: 30, willing_to_relocate: true,
    summary: "Backend engineer who builds reliable APIs.", explicit_answers: { work_authorization: "Yes", requires_sponsorship: "No" },
    ...overrides,
  };
}

export function field(partial: Partial<FieldDescriptor> & { label: string }): FieldDescriptor {
  return { field_id: partial.field_id ?? `f-${Math.random().toString(36).slice(2, 8)}`, name: "", html_type: "text", required: false, options: [], maxlength: null, placeholder: "", section: "", ...partial };
}

export function setBody(html: string): void { document.body.innerHTML = html; }

export const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
