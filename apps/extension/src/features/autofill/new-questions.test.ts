import { describe, expect, it } from "vitest";
import { findSavedAnswer, mapFields, type ScannedField } from "./chrome-api.ts";
import { upsertAnswers } from "./answers.ts";
import { computeNewQuestions, validAnswer } from "./new-questions.ts";
import type { ResumeProfile } from "@rezume/contracts";

const f = (id: string, question: string, extra: Partial<ScannedField> = {}): ScannedField => ({ id, label: question, question, inputType: "text", kind: "text", required: false, hasValue: false, ...extra });
const profile = { schemaVersion: 1, id: "p", updatedAt: "", contact: { fullName: "Jordan Avery", email: "j@example.test", links: [] }, skills: [], experience: [], education: [], certifications: [], projects: [], customSections: [] } as unknown as ResumeProfile;

describe("new questions", () => {
  const fields = [
    f("a", "Email address", { inputType: "email" }),
    f("b", "Why do you want to work with our team?", { kind: "textarea" }),
    f("c", "What is your gender?"),
    f("d", "Preferred pronouns"),
    f("e", "How did you hear about us?", { kind: "select", options: ["Friend", "Job board"] }),
    f("g", "Already typed", { hasValue: true }),
  ];
  it("keeps only unmatched, non-sensitive, empty fields", () => {
    const m = mapFields(fields, profile, []);
    const q = computeNewQuestions(fields, m.candidates, m.skipped);
    expect(q.map((x) => x.fieldId)).toEqual(["b", "e"]);
    expect(q[0].kind).toBe("textarea");
    expect(q[1].kind).toBe("choice");
  });
  it("a saved answer is suggested for a similar question on another page and leaves the new list", () => {
    const saved = upsertAnswers([], [{ question: "Why do you want to work with our team?", answer: "I like the mission." }], "2026-01-01");
    const other = [f("x", "Why do you want to work with our team")];
    const m = mapFields(other, profile, saved);
    expect(m.candidates[0]).toMatchObject({ source: "answer", value: "I like the mission." });
    expect(computeNewQuestions(other, m.candidates, m.skipped)).toEqual([]);
    expect(findSavedAnswer("Why do you want to work with our team?", saved)).toBeTruthy();
  });
  it("never accepts empty answers or dropdown values outside the options", () => {
    const choice = computeNewQuestions(fields, [], fields.map((x) => ({ fieldId: x.id, reason: "No confident match to a profile fact" }))).find((q) => q.kind === "choice")!;
    expect(validAnswer(choice, "Friend")).toBe("Friend");
    expect(validAnswer(choice, "Billboard")).toBeUndefined();
    expect(validAnswer(choice, "   ")).toBeUndefined();
  });
});
