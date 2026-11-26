// Silent learning (#9): what the user typed becomes saved answers, except sensitive questions, empty values and
// anything that looks like a code, password or ID. Undo restores the previous state.
import { describe, expect, it } from "vitest";
import { forgetLearned, learnFromUserValues, learningOffFor, looksSecret, setLearningOff } from "./learn";
import type { SavedAnswer } from "./chrome-api";
import type { UserValue } from "../journey/contracts";

const NOW = "2026-11-26T09:00:00.000Z";
const uv = (question: string, value: string, kind: UserValue["kind"] = "text"): UserValue => ({ fieldId: `f-${question.slice(0, 8)}`, question, value, kind });
const saved = (id: string, question: string, answer: string): SavedAnswer => ({ id, question, answer, updatedAt: "2026-01-01T00:00:00.000Z", uses: 2 });

describe("looksSecret", () => {
  it.each<[string, string, boolean]>([
    ["482913", "Enter the code we sent", true],
    ["482913", "Postal code", false],
    ["560001", "PIN code", false],
    ["1500000", "Current CTC", false],
    ["30", "Notice period (days)", false],
    ["1234 5678 9012", "Identity number", true],
    ["4111 1111 1111 1111", "Card", true],
    ["123-45-6789", "Number", true],
    ["ABCDE1234F", "Tax", true],
    ["K1234567", "Document", true],
    ["GB82WEST12345698765432", "Account", true],
    ["HDFC0001234", "Branch", true],
    ["Tr0ub4dor&3", "Choose something", true],
    ["sk-live-abcdefghijklmnop", "Key", true],
    ["eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig", "Token", true],
    ["a8f3k29dk3m2k5d9s0d1k2", "Reference", true],
    ["https://github.com/someone", "GitHub", false],
    ["someone@example.com", "Email", false],
    ["Bengaluru, India", "Preferred location", false],
    ["Yes", "Willing to relocate?", false],
    ["I enjoy building reliable systems.", "Why us?", false],
  ])("%s (%s) → %s", (value, question, expected) => {
    expect(looksSecret(value, question)).toBe(expected);
  });
});

describe("learnFromUserValues", () => {
  it("saves non-sensitive typed and chosen values", () => {
    const result = learnFromUserValues([], [uv("Preferred work location", "Bengaluru"), uv("Willing to relocate?", "Yes", "choice")], NOW);
    expect(result.answers.map((a) => [a.question, a.answer, a.updatedAt])).toEqual([["Preferred work location", "Bengaluru", NOW], ["Willing to relocate?", "Yes", NOW]]);
    expect(result.saved.map((s) => s.question)).toEqual(["Preferred work location", "Willing to relocate?"]);
    expect(result.skipped).toEqual([]);
  });

  it.each<[string, string, string]>([
    ["What is your gender?", "Female", "sensitive"],
    ["Passport number", "Z1234567", "sensitive"],
    ["Are you authorized to work in the US?", "Yes", "sensitive"],
    ["Date of birth", "01/01/1999", "sensitive"],
    ["Enter OTP", "123456", "sensitive"],
    ["Create a password", "Secret#2026", "sensitive"],
    ["Current salary", "50000", "sensitive"],
    ["Preferred location", "   ", "empty"],
    ["Verification", "839201", "looks_secret"],
    ["Reference", "ABCDE1234F", "looks_secret"],
    ["   ", "Something", "no_question"],
    ["Cover note", "x".repeat(2100), "too_long"],
  ])("skips %j (%s)", (question, value, reason) => {
    const result = learnFromUserValues([], [uv(question, value)], NOW);
    expect(result.answers).toEqual([]);
    expect(result.skipped).toEqual([{ question: question.trim(), reason }]);
  });

  it("dedupes values with the same meaning in one batch (first wins)", () => {
    const result = learnFromUserValues([], [uv("Notice period", "30 days"), uv("Notice period *", "60 days")], NOW);
    expect(result.answers.map((a) => a.answer)).toEqual(["30 days"]);
    expect(result.skipped).toEqual([{ question: "Notice period", reason: "duplicate" }]);
  });

  it("an unchanged saved answer is not re-saved", () => {
    const existing = [saved("a1", "What is your notice period?", "30 days")];
    const result = learnFromUserValues(existing, [uv("Notice period?", "30 days")], NOW);
    expect(result.answers).toBe(existing);
    expect(result.skipped[0].reason).toBe("unchanged");
  });

  it("a changed value updates the saved answer and remembers the previous one", () => {
    const existing = [saved("a1", "What is your notice period?", "30 days")];
    const result = learnFromUserValues(existing, [uv("Notice period?", "Immediate")], NOW);
    expect(result.answers).toEqual([{ ...existing[0], answer: "Immediate", updatedAt: NOW }]);
    expect(result.saved[0].previous).toEqual(existing[0]);
    expect(existing[0].answer).toBe("30 days");
  });

  it("respects the per-host 'don't learn here' list (subdomains included)", () => {
    const result = learnFromUserValues([], [uv("Preferred location", "Pune")], NOW, { host: "careers.acme.example", offHosts: ["acme.example"] });
    expect(result.answers).toEqual([]);
    expect(result.skipped).toEqual([{ question: "Preferred location", reason: "learning_off_here" }]);
  });

  it("other hosts still learn", () => {
    expect(learnFromUserValues([], [uv("Preferred location", "Pune")], NOW, { host: "jobs.other.example", offHosts: ["acme.example"] }).answers).toHaveLength(1);
  });

  it("accepts a Date for now and handles an empty batch", () => {
    expect(learnFromUserValues([], [uv("Preferred location", "Pune")], new Date(NOW)).answers[0].updatedAt).toBe(NOW);
    expect(learnFromUserValues([], [], NOW)).toEqual({ answers: [], saved: [], skipped: [] });
  });
});

describe("forgetLearned (undo)", () => {
  it("removes newly learned answers", () => {
    const result = learnFromUserValues([saved("keep", "How did you hear about us?", "LinkedIn")], [uv("Preferred location", "Pune")], NOW);
    expect(forgetLearned(result.answers, result.saved.map((s) => s.id))).toEqual([saved("keep", "How did you hear about us?", "LinkedIn")]);
  });

  it("restores the previous value of a changed answer", () => {
    const existing = [saved("a1", "Notice period", "30 days")];
    const result = learnFromUserValues(existing, [uv("Notice period", "Immediate")], NOW);
    expect(forgetLearned(result.answers, ["a1"], result.saved)).toEqual(existing);
  });

  it("no ids is a no-op", () => {
    const list = [saved("a", "Q one", "x")];
    expect(forgetLearned(list, [])).toBe(list);
  });
});

describe("don't-learn-here list", () => {
  it.each<[string, string[], boolean]>([
    ["jobs.acme.example", ["acme.example"], true],
    ["acme.example", ["acme.example"], true],
    ["notacme.example", ["acme.example"], false],
    ["JOBS.ACME.EXAMPLE", ["*.acme.example"], true],
    ["acme.example", [], false],
  ])("%s with %j → %s", (host, list, off) => {
    expect(learningOffFor(host, list)).toBe(off);
  });

  it("setLearningOff adds and removes without duplicates", () => {
    const on = setLearningOff(["b.example"], "A.example", true);
    expect(on).toEqual(["a.example", "b.example"]);
    expect(setLearningOff(on, "a.example", true)).toEqual(["a.example", "b.example"]);
    expect(setLearningOff(on, "a.example", false)).toEqual(["b.example"]);
  });
});
