import { describe, expect, it } from "vitest";
import type { ResumeProfile } from "@rezume/contracts";
import { classifyField, findSavedAnswer, flattenProfile, mapFields, matchOption, yearsOfExperience, type ScannedField, type SavedAnswer } from "./chrome-api.ts";
import { upsertAnswers } from "./answers.ts";

const f = (id: string, question: string, extra: Partial<ScannedField> = {}): ScannedField => ({ id, label: question, question, inputType: "text", kind: "text", required: false, hasValue: false, ...extra });
const profile: ResumeProfile = {
  schemaVersion: 1, id: "p", updatedAt: "",
  contact: { fullName: "Jordan Lee Avery", email: "j@example.test", phone: "+1 555 010 0142", location: "Austin, TX, United States", links: [{ label: "LinkedIn", url: "https://www.linkedin.com/in/x" }] },
  skills: [{ id: "s", name: "TypeScript", sourceType: "user", confidence: "high" }],
  experience: [
    { id: "e1", title: "Senior Software Engineer", employer: "Lumen Labs", startDate: "2022-03", current: true, bullets: [] },
    { id: "e2", title: "Software Engineer", employer: "Brightway Co", startDate: "2019-06", endDate: "2022-02", bullets: [] },
  ],
  education: [{ id: "ed", institution: "Riverbend University", degree: "Bachelor of Science", field: "Computer Science", endDate: "2019-05", details: "GPA: 3.7" }],
  certifications: [], projects: [], customSections: [],
};

describe("profile facts", () => {
  it("uses the current (not the last-listed) role and splits location", () => {
    const facts = flattenProfile(profile, new Date("2026-11-21"));
    expect(facts).toMatchObject({ currentTitle: "Senior Software Engineer", currentEmployer: "Lumen Labs", city: "Austin", region: "TX", country: "United States", school: "Riverbend University", graduationYear: "2019", gpa: "3.7", firstName: "Jordan", lastName: "Avery" });
  });
  it("counts experience without double-counting overlaps", () => {
    expect(yearsOfExperience(profile, new Date("2026-11-21"))).toBeCloseTo(7.4, 0);
  });
});

describe("classification", () => {
  it.each([
    ["Given name", "firstName"], ["Surname", "lastName"], ["E-mail address", "email"], ["Mobile", "phone"], ["Phone (include country code)", "phone"],
    ["LinkedIn URL", "linkedin"], ["Website / Portfolio", "website"], ["University", "school"], ["Area of study", "fieldOfStudy"],
    ["Graduation date", "graduationYear"], ["Which company do you currently work for?", "currentEmployer"], ["City, State", "location"], ["City", "city"],
  ])("%s → %s", (question, key) => { expect(classifyField(f("x", question))?.key).toBe(key); });

  it("skips other people's details and other websites", () => {
    expect(classifyField(f("x", "Name", { context: "Professional references" }))).toBeUndefined();
    expect(classifyField(f("x", "Emergency contact phone"))).toBeUndefined();
    expect(classifyField(f("x", "Other website"))).toBeUndefined();
    expect(classifyField(f("x", "Preferred name"))).toBeUndefined();
  });
});

describe("choices", () => {
  it("matches countries, states, degrees, ranges and yes/no", () => {
    expect(matchOption(["India", "United States of America"], "United States", "country")).toBe("United States of America");
    expect(matchOption(["Texas", "Utah"], "TX", "region")).toBe("Texas");
    expect(matchOption(["High school", "Bachelor's", "Master's"], "Bachelor of Science", "degree")).toBe("Bachelor's");
    expect(matchOption(["0-1", "2-4", "5-7", "8+"], "7", "yearsExperience")).toBe("5-7");
    expect(matchOption(["Less than 1 year", "1 to 3 years", "10 or more years"], "12", "yearsExperience")).toBe("10 or more years");
    expect(matchOption(["Yes, I am", "No"], "Yes")).toBe("Yes, I am");
    expect(matchOption(["Option A", "Option B"], "United States", "country")).toBeUndefined();
  });
});

describe("saved answers", () => {
  const answers: SavedAnswer[] = [
    { id: "1", question: "How did you hear about us?", answer: "Company careers page", updatedAt: "" },
    { id: "2", question: "What is your notice period?", answer: "30 days", updatedAt: "" },
  ];
  it("recognises the same question in other words", () => {
    expect(findSavedAnswer("Where did you find this job posting?", answers)?.answer.id).toBe("1");
    expect(findSavedAnswer("When can you start?", answers)?.answer.id).toBe("2");
    expect(findSavedAnswer("What is your favourite colour?", answers)).toBeUndefined();
  });
  it("updates near-duplicate questions instead of adding new ones", () => {
    const next = upsertAnswers(answers, [{ question: "What is your notice period? *", answer: "2 weeks" }]);
    expect(next).toHaveLength(2);
    expect(next.find((a) => a.id === "2")?.answer).toBe("2 weeks");
  });
  it("maps a saved yes/no answer onto radio choices", () => {
    const result = mapFields([f("r", "Are you willing to relocate?", { kind: "radio", inputType: "radio", options: ["Yes", "No"] })], profile, [{ id: "3", question: "Willing to relocate?", answer: "Yes", updatedAt: "" }]);
    expect(result.candidates[0]).toMatchObject({ value: "Yes", source: "answer" });
  });
});

describe("conservative degree matching", () => {
  it("refuses to guess between two degrees of the same level", () => {
    expect(matchOption(["Bachelor of Arts", "Bachelor of Engineering"], "Bachelor of Science", "degree")).toBeUndefined();
    expect(matchOption(["Bachelor of Arts", "Bachelor of Science (BS)"], "Bachelor of Science", "degree")).toBe("Bachelor of Science (BS)");
  });
});

describe("v0.8 QA defects", () => {
  it("matchOption never takes a different place by prefix/contains", () => {
    expect(matchOption(["Nigeria", "Chad"], "Niger", "country")).toBeUndefined();
    expect(matchOption(["West Virginia", "Oregon"], "Virginia", "region")).toBeUndefined();
    expect(matchOption(["Equatorial Guinea", "Ghana"], "Guinea", "country")).toBeUndefined();
  });
  it("matchOption treats several yes-options as no match", () => {
    expect(matchOption(["Yes, full time", "Yes, part time"], "Yes")).toBeUndefined();
    expect(matchOption(["Yes, I am", "No"], "Yes")).toBe("Yes, I am");
  });
  it("a phone country code field is not filled with the phone number", () => {
    expect(mapFields([f("cc", "Phone country code")], profile).candidates).toEqual([]);
    expect(mapFields([f("p", "Phone number (include country code)", { inputType: "tel" })], profile).candidates[0]?.factKey).toBe("phone");
  });
  it("'open source' is not the heard-about-us intent", () => {
    const saved: SavedAnswer[] = [{ id: "1", question: "How did you hear about us?", answer: "Company careers page", updatedAt: "" }];
    expect(findSavedAnswer("Do you have open source experience?", saved)).toBeUndefined();
    expect(findSavedAnswer("Referral source", saved)?.answer.id).toBe("1");
  });
});
