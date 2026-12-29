import { describe, expect, it } from "vitest";
import { LocalFieldMapper, needsReview } from "../src/core/LocalFieldMapper";
import { closestOption, rangeOf, truthy } from "../src/core/options";
import { asha, field } from "./helpers";

const fixed = () => new Date("2026-01-01T00:00:00Z");
const mapper = new LocalFieldMapper(undefined, fixed);
const one = (f: Parameters<typeof field>[0], p = asha()) => mapper.mapOne(field(f), p);

describe("LocalFieldMapper", () => {
  it("maps identity fields from the profile with high confidence", () => {
    const m = one({ label: "First Name", field_id: "fn" });
    expect(m).toMatchObject({ field_id: "fn", key: "first_name", value: "Asha", source: "profile", needs_review: false });
    expect(one({ label: "Email", html_type: "email" }).value).toBe("asha@example.test");
    expect(one({ label: "LinkedIn Profile", html_type: "url" }).value).toContain("linkedin.com");
  });
  it("derives names with source rule", () => {
    const p = asha({ first_name: "", last_name: "" });
    expect(one({ label: "First name" }, p)).toMatchObject({ value: "Asha", source: "rule" });
    expect(one({ label: "Last name" }, p)).toMatchObject({ value: "Verma", source: "rule" });
    expect(one({ label: "Full name" }, asha({ full_name: "" }))).toMatchObject({ value: "Asha Verma", source: "rule" });
  });
  it("sensitive keys come only from explicit_answers", () => {
    expect(one({ label: "Are you legally authorized to work in India?", html_type: "radio", options: ["Yes", "No"] })).toMatchObject({ key: "work_authorization", value: "Yes", source: "explicit", needs_review: false });
    const g = one({ label: "Gender", html_type: "select", options: ["Female", "Male", "Prefer not to say"] });
    expect(g).toMatchObject({ key: "gender", value: null, source: "none", needs_review: true });
  });
  it("an explicit answer picks the matching option", () => {
    const m = one({ label: "Gender", html_type: "select", options: ["Woman", "Man", "Decline to self-identify"] }, asha({ explicit_answers: { gender: "Decline to self-identify" } }));
    expect(m).toMatchObject({ value: "Decline to self-identify", source: "explicit" });
  });
  it("never invents free-text answers", () => {
    for (const label of ["Why do you want to work at Example Corp?", "Why this role?", "Additional information", "How did you hear about us?"]) {
      expect(one({ label, html_type: "textarea" })).toMatchObject({ value: null, source: "none", needs_review: true });
    }
  });
  it("about_you uses the summary but asks for review", () => {
    expect(one({ label: "Tell us about yourself", html_type: "textarea" })).toMatchObject({ value: "Backend engineer who builds reliable APIs.", needs_review: true });
  });
  it("maps notice period to the closest option", () => {
    const m = one({ label: "Notice Period", html_type: "select", options: ["Immediate", "15 days or less", "1 month", "2 months", "3 months"] });
    expect(m.value).toBe("1 month");
    expect(one({ label: "Notice period", html_type: "number" }).value).toBe("30");
  });
  it("maps experience and CTC ranges", () => {
    expect(one({ label: "Total experience", html_type: "select", options: ["0-1 years", "1-3 years", "3-5 years", "5+ years"] }).value).toBe("1-3 years");
    expect(one({ label: "Current CTC", html_type: "radio", options: ["0-5 LPA", "5-10 LPA", "10-15 LPA", "15+ LPA"] }).value).toBe("10-15 LPA");
    expect(one({ label: "Expected CTC (LPA)", html_type: "text" }).value).toBe("18");
  });
  it("booleans become Yes/No options or checkbox ticks", () => {
    expect(one({ label: "Are you willing to relocate?", html_type: "radio", options: ["Yes", "No"] }).value).toBe("Yes");
    expect(one({ label: "Willing to relocate", html_type: "checkbox" }).value).toBe(true);
    expect(one({ label: "Willing to relocate?", html_type: "text" }).value).toBe("Yes");
    expect(one({ label: "Willing to relocate", html_type: "radio", options: ["Yes", "No"] }, asha({ willing_to_relocate: null })).value).toBe(null);
  });
  it("skills: list for checkbox groups, text otherwise", () => {
    expect(one({ label: "Skills", html_type: "checkbox", options: ["Python", "Go", "React"] }).value).toEqual(["Python", "React"]);
    expect(one({ label: "Key skills", html_type: "textarea" }).value).toBe("Python, TypeScript, React, SQL");
  });
  it("date available = today + notice period, needs review", () => {
    expect(one({ label: "Earliest start date", html_type: "date" })).toMatchObject({ value: "2026-01-31", source: "rule", needs_review: true });
  });
  it("trims to maxlength and lowers confidence", () => {
    const m = one({ label: "Tell us about yourself", html_type: "textarea", maxlength: 10 });
    expect(m.value).toBe("Backend en");
    expect(m.needs_review).toBe(true);
  });
  it("unmatched options keep the value but need review", () => {
    const m = one({ label: "Country", html_type: "select", options: ["Germany", "France"] });
    expect(m).toMatchObject({ value: "India", needs_review: true });
    expect(m.confidence).toBeLessThan(0.75);
  });
  it("education fields from the first entry", () => {
    expect(one({ label: "Graduation Year" }).value).toBe("2021");
    expect(one({ label: "University" }).value).toBe("Example Institute of Technology");
  });
  it("resume uploads are left for the file input", () => {
    expect(one({ label: "Resume", html_type: "file" })).toMatchObject({ key: "resume_file", value: null, needs_review: true });
  });
  it("maps a whole list and passes hints", () => {
    const out = mapper.map([field({ label: "", field_id: "first_name" }), field({ label: "Email", field_id: "e" })], asha(), { first_name: "first_name" });
    expect(out.map((m) => m.value)).toEqual(["Asha", "asha@example.test"]);
  });
  it("needsReview rule from CONTRACTS.md", () => {
    expect(needsReview({ confidence: 0.74, source: "profile", key: "email" })).toBe(true);
    expect(needsReview({ confidence: 0.9, source: "llm", key: "why_company" })).toBe(true);
    expect(needsReview({ confidence: 1, source: "profile", key: "gender" })).toBe(true);
    expect(needsReview({ confidence: 1, source: "explicit", key: "gender" })).toBe(false);
    expect(needsReview({ confidence: 0.8, source: "rule", key: "first_name" })).toBe(false);
  });
});

describe("option matching", () => {
  it("parses ranges", () => {
    expect(rangeOf("Immediate", "days")).toEqual([0, 0]);
    expect(rangeOf("2 months", "days")).toEqual([60, 60]);
    expect(rangeOf("More than 3 months", "days")).toEqual([90, Infinity]);
    expect(rangeOf("15 days or less", "days")).toEqual([0, 15]);
    expect(rangeOf("3-5 years", "years")).toEqual([3, 5]);
    expect(rangeOf("10+ LPA", "lpa")).toEqual([10, Infinity]);
  });
  it("truthy", () => {
    expect(truthy("Yes, I am")).toBe(true);
    expect(truthy("No")).toBe(false);
    expect(truthy("Maybe")).toBeUndefined();
  });
  it("closestOption prefers exact, then yes/no, then containment", () => {
    expect(closestOption(["India", "Indonesia"], "india")).toMatchObject({ text: "India", exact: true });
    expect(closestOption(["Yes, I am authorized", "No"], true)?.text).toBe("Yes, I am authorized");
    expect(closestOption(["Bengaluru, Karnataka", "Pune"], "Bengaluru")?.text).toBe("Bengaluru, Karnataka");
    expect(closestOption(["A", "B"], "zzz")).toBeUndefined();
    expect(closestOption([], "x")).toBeUndefined();
  });
});
