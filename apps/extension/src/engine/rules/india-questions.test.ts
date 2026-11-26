// Keka / Darwinbox / Indian-portal question wording (#21): the rules' synonym and sensitive-phrase data, and how
// the existing classifiers (page engine classifyQuestion, panel classifyField / mapFields, saved-answer matching)
// treat those questions. PAN, Aadhaar, UAN, bank details are SENSITIVE: never filled, saved or suggested.
import { describe, expect, it } from "vitest";
import type { ResumeProfile } from "@rezume/contracts";
import bundledJson from "../../rules/default-rules.json";
import { classifyQuestion } from "../questions";
import { classifyField, findSavedAnswer, isSensitiveField, mapFields, type SavedAnswer, type ScannedField } from "../../features/autofill/chrome-api";
import { activeRules, applyCachedRules, bundledRules, loadCachedRules, resetActiveRules } from "./active";
import { isRuleSensitive, normalizeQuestion, questionIntent } from "./synonyms";
import type { RulesData } from "./validate";

const rules = bundledJson as unknown as RulesData;
const field = (id: string, question: string, extra: Partial<ScannedField> = {}): ScannedField => ({ id, label: question, question, inputType: "text", kind: "text", required: false, hasValue: false, ...extra });
const profile: ResumeProfile = {
  schemaVersion: 1, id: "p", updatedAt: "",
  contact: { fullName: "Anika Rao", email: "anika@example.test", phone: "+91 98765 43210", location: "Bengaluru, Karnataka, India", links: [] },
  skills: [], certifications: [], projects: [], customSections: [], education: [],
  experience: [{ id: "e1", title: "Software Engineer", employer: "Kaveri Ledger Systems", startDate: "2021-01", endDate: "2025-12", bullets: [] }],
};
const answer = (question: string, value: string): SavedAnswer => ({ id: question, question, answer: value, updatedAt: "2026-11-01" });

describe("normalizeQuestion", () => {
  it("lowercases, drops punctuation and asterisks, folds apostrophes", () => {
    expect(normalizeQuestion("  Notice Period (in Days)* ")).toBe("notice period in days");
    expect(normalizeQuestion("Candidate’s PAN No.")).toBe("candidates pan no");
  });
});

describe("questionIntent: Keka / Darwinbox / portal wordings", () => {
  it.each<[string, string]>([
    ["Notice Period (in days)", "notice_period"],
    ["What is your notice period?", "notice_period"],
    ["Official notice period", "notice_period"],
    ["How soon can you join?", "notice_period"],
    ["Earliest joining date", "notice_period"],
    ["Are you currently serving notice?", "serving_notice"],
    ["Last Working Day (if serving notice)", "serving_notice"],
    ["Current CTC (in LPA)", "current_ctc"],
    ["CCTC", "current_ctc"],
    ["Current Annual CTC (INR)", "current_ctc"],
    ["Expected CTC (in LPA)", "expected_ctc"],
    ["ECTC", "expected_ctc"],
    ["Salary expectations", "expected_ctc"],
    ["Total Experience (Years)", "total_experience_years"],
    ["Total work experience", "total_experience_years"],
    ["Total Experience (Months)", "total_experience_months"],
    ["Experience in months", "total_experience_months"],
    ["Current Location", "current_location"],
    ["Current City", "current_location"],
    ["Preferred Location(s)", "preferred_location"],
    ["Preferred job location", "preferred_location"],
  ])("%s → %s", (question, key) => {
    expect(questionIntent(question, rules)).toBe(key);
  });
  it.each(["Why do you want to join us?", "Pan India relocation okay?", "", "Expected joining bonus"])("%j has no intent", (question) => {
    expect(questionIntent(question, rules)).toBeUndefined();
  });
  it("the longest phrase wins (months beats years)", () => {
    expect(questionIntent("Total experience in months", rules)).toBe("total_experience_months");
    expect(questionIntent("Total experience", rules)).toBe("total_experience_years");
  });
});

describe("isRuleSensitive: government / tax / bank ids", () => {
  it.each(["PAN", "PAN No.", "PAN Number", "PAN Card Number", "Permanent Account Number (PAN)", "PAN details", "Aadhaar Number", "Aadhar No", "UAN", "UAN Number", "PF Number", "IFSC Code", "Bank Account Number", "Passport Number"])("%s is sensitive", (question) => {
    expect(isRuleSensitive(question, rules)).toBe(true);
  });
  it.each(["Pan India relocation okay?", "Company name", "Expected CTC", "Notice period", "Panel interview availability", "Japan visa?"])("%s is not (by these phrases)", (question) => {
    expect(isRuleSensitive(question, rules)).toBe(false);
  });
});

describe("page-engine classifier (classifyQuestion) on Indian ATS questions", () => {
  it.each(["PAN", "PAN No.", "PAN Number", "PAN Card No", "Permanent Account Number", "Aadhaar Number", "UAN Number", "Universal Account Number (UAN)", "EPF Account Number", "ESIC Number", "IFSC Code"])("%s → secret (never read or written)", (question) => {
    expect(classifyQuestion(question).qclass).toBe("secret");
  });
  it.each(["Current CTC", "Current CTC (in LPA)", "Current Annual CTC", "Current Fixed CTC", "CCTC", "Present salary", "Last drawn salary"])("%s → sensitive (saved answer only, never guessed)", (question) => {
    expect(classifyQuestion(question).qclass).toBe("sensitive");
  });
  it.each(["Expected CTC (in LPA)", "ECTC", "Notice Period (in days)", "Total Experience (Years)", "Total Experience (Months)", "Current Location", "Preferred Location", "Pan India relocation okay?"])("%s → normal", (question) => {
    expect(classifyQuestion(question).qclass).toBe("normal");
  });
  it("every bundled sensitive phrase is a secret for the page engine too", () => {
    for (const phrase of rules.sensitiveQuestions ?? []) expect(classifyQuestion(phrase.replace(/^=/, "")).qclass, phrase).toBe("secret");
  });
});

describe("panel matcher (classifyField / isSensitiveField / mapFields)", () => {
  it("Total Experience (Years) is years of experience; (Months) is not", () => {
    expect(classifyField(field("y", "Total Experience (Years)"))?.key).toBe("yearsExperience");
    expect(classifyField(field("m", "Total Experience (Months)"))).toBeUndefined();
    expect(classifyField(field("m2", "Total experience", { name: "total_exp_months", label: "Total experience · Months" }))).toBeUndefined();
  });
  it("current location / city is the profile location; preferred location is not", () => {
    expect(classifyField(field("a", "Current Location"))?.key).toBe("location");
    expect(classifyField(field("b", "Current City"))?.key).toBe("location");
    expect(classifyField(field("c", "Preferred Location"))).toBeUndefined();
  });
  it.each(["PAN", "PAN No.", "PAN Number", "UAN Number", "Current CTC", "CCTC", "Current Annual CTC", "IFSC Code"])("%s is excluded as sensitive even without a page-engine class", (question) => {
    expect(isSensitiveField(field("x", question))).toBe(true);
  });
  it("a Keka-style form: PAN and current CTC are never filled; the rest come from the profile or saved answers", () => {
    const fields = [
      field("pan", "PAN Number"),
      field("pan2", "PAN"),
      field("cctc", "Current CTC (in LPA)"),
      field("ectc", "Expected CTC (in LPA)"),
      field("np", "Notice Period (in days)"),
      field("expy", "Total Experience (Years)", { inputType: "number" }),
      field("expm", "Total Experience (Months)", { inputType: "number" }),
      field("loc", "Current Location"),
      field("pref", "Preferred Location"),
    ];
    const saved = [answer("What is your expected CTC?", "18 LPA"), answer("What is your notice period?", "30"), answer("PAN Number", "ABCDE1234F"), answer("Current CTC", "12 LPA")];
    const { candidates, skipped } = mapFields(fields, profile, saved);
    const by = Object.fromEntries(candidates.map((c) => [c.fieldId, c.value]));
    expect(by).toEqual({ ectc: "18 LPA", np: "30", expy: "4", loc: "Bengaluru, Karnataka, India" });
    const reason = Object.fromEntries(skipped.map((s) => [s.fieldId, s.reason]));
    for (const id of ["pan", "pan2", "cctc"]) expect(reason[id]).toMatch(/Sensitive/);
    expect(reason.expm).toBe("No confident match to a profile fact");
    expect(reason.pref).toBe("No confident match to a profile fact");
  });
  it("Darwinbox wording variants reach the same saved answers", () => {
    const saved = [answer("Notice period", "60 days"), answer("Expected CTC", "20 LPA")];
    expect(findSavedAnswer("Notice Period (in days)", saved)?.answer.answer).toBe("60 days");
    expect(findSavedAnswer("How soon can you join?", saved)?.answer.answer).toBe("60 days");
    expect(findSavedAnswer("Expected CTC (in LPA)", saved)?.answer.answer).toBe("20 LPA");
  });
  it("a saved PAN answer is never offered for a PAN question", () => {
    expect(findSavedAnswer("PAN Number", [answer("PAN Number", "ABCDE1234F")])).toBeUndefined();
  });
});

describe("active rules (page engine) with cached remote rules", () => {
  const remote = { schema: 1, version: "2026.12.03-1", issuedAt: "2026-12-03", atsHosts: [], atsMarkers: [], portals: [], questionSynonyms: { notice_period: ["joining period"] }, sensitiveQuestions: ["voter id"] };
  it("applies a valid cached bundle over the bundled rules", () => {
    const applied = applyCachedRules({ checkedAt: 1, bundle: remote });
    expect(applied).toEqual({ usedRemote: true, version: "2026.12.03-1", errors: [] });
    expect(questionIntent("Joining period", activeRules())).toBe("notice_period");
    expect(questionIntent("Notice period", activeRules())).toBeUndefined();
    expect(isRuleSensitive("Voter ID", activeRules())).toBe(true);
    expect(isRuleSensitive("PAN", activeRules())).toBe(true);
    resetActiveRules();
  });
  it.each<[string, unknown]>([["nothing cached", undefined], ["no bundle yet", { checkedAt: 1 }], ["junk", "<html>"], ["invalid bundle", { checkedAt: 1, bundle: { ...remote, schema: 2 } }]])("keeps the bundled rules: %s", (_name, entry) => {
    expect(applyCachedRules(entry).usedRemote).toBe(false);
    expect(activeRules()).toBe(bundledRules());
  });
  it("loadCachedRules reads through storage and survives a storage error", async () => {
    const key = "rezume.rules.v1";
    expect((await loadCachedRules(async () => ({ [key]: { checkedAt: 1, bundle: remote } }), key)).usedRemote).toBe(true);
    expect((await loadCachedRules(async () => { throw new Error("gone"); }, key)).usedRemote).toBe(false);
    expect(activeRules()).toBe(bundledRules());
  });
});
