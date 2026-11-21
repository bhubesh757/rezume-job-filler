// Saved-answer matching by meaning (chrome-api.ts findSavedAnswer / questionSimilarity), acceptance area 2-3.
import { describe, expect, it } from "vitest";
import { findSavedAnswer, questionSimilarity, type SavedAnswer } from "./chrome-api.ts";

const saved = (id: string, question: string, answer: string): SavedAnswer => ({ id, question, answer, updatedAt: "2026-11-01T00:00:00Z" });
const library: SavedAnswer[] = [
  saved("heard_about", "How did you hear about us?", "Company careers page"),
  saved("notice_period", "What is your notice period?", "30 days"),
  saved("expected_salary", "Expected salary", "Open to discussing"),
  saved("relocate", "Are you willing to relocate?", "Yes"),
  saved("why_company", "Why do you want to work here?", "I like the team."),
];

describe("questionSimilarity", () => {
  it.each([
    ["Years of Kubernetes experience", "Years of Kubernetes experience", 1],
    ["Preferred pronouns", "Quarterly revenue forecast", 0],
    ["the and of", "What is your notice period?", 0],
    ["", "Expected salary", 0],
  ])("%j vs %j scores %d", (a, b, score) => {
    expect(questionSimilarity(a, b)).toBeCloseTo(score, 5);
  });

  it("is symmetric", () => {
    const a = "How many years of Kubernetes experience do you have?";
    const b = "Years of relevant Kubernetes experience";
    expect(questionSimilarity(a, b)).toBeCloseTo(questionSimilarity(b, a), 10);
  });

  it("ignores case and punctuation", () => {
    expect(questionSimilarity("EXPECTED salary!!", "expected Salary")).toBeCloseTo(1, 5);
  });
});

describe("findSavedAnswer: the same question in other words", () => {
  it.each([
    ["Where did you see this job posting?", "heard_about"],
    ["How did you come across this opening?", "heard_about"],
    ["Where did you find this role?", "heard_about"],
    ["What is your earliest joining date?", "notice_period"],
    ["When can you start?", "notice_period"],
    ["How soon can you join?", "notice_period"],
    ["What are your salary expectations?", "expected_salary"],
    ["Desired compensation", "expected_salary"],
    ["Are you open to relocation?", "relocate"],
    ["What excites you about our product?", "why_company"],
  ])("%j finds the %j answer", (question, id) => {
    const hit = findSavedAnswer(question, library);
    expect(hit?.answer.id).toBe(id);
    expect(hit?.score).toBeGreaterThanOrEqual(0.6);
  });

  it("uses the closest wording when two saved answers share an intent", () => {
    const answers = [saved("a", "How did you hear about us?", "Careers"), saved("b", "How did you hear about this job posting?", "Referral")];
    expect(findSavedAnswer("How did you hear about this job posting?", answers)?.answer.id).toBe("b");
  });

  it("a long question sharing many words with a saved question finds it on word overlap", () => {
    const answers = [saved("k", "How many years of Kubernetes experience do you have?", "6")];
    expect(findSavedAnswer("Years of relevant Kubernetes experience", answers)?.answer.id).toBe("k");
  });
});

describe("findSavedAnswer: different questions must not share an answer", () => {
  it.each([
    ["Favourite colour"],
    ["Describe a time you disagreed with a manager"],
    ["Are you open to remote work?", ],
    ["Why do you want to work here?", ],
  ])("%j gets %s", (question) => {
    const onlyRelocate = [saved("relocate", "Are you willing to relocate?", "Yes")];
    expect(findSavedAnswer(question, onlyRelocate)).toBeUndefined();
  });

  it.each([
    ["Expected salary", "Expected start date"],
    ["Preferred shift time", "Preferred start date"],
    ["Preferred pronouns", "Preferred work location"],
  ])("%j does not borrow the answer to %j (one generic shared word)", (question, other) => {
    expect(findSavedAnswer(question, [saved("o", other, "July")])).toBeUndefined();
  });

  it("'Expected salary' is not 'Current salary' (the score stays under the threshold)", () => {
    const current = [saved("cur", "Current salary", "120000")];
    expect(findSavedAnswer("Expected salary", current)).toBeUndefined();
  });

  it("an empty library never matches", () => {
    expect(findSavedAnswer("How did you hear about us?", [])).toBeUndefined();
  });

  it("a question with only stop words matches nothing", () => {
    expect(findSavedAnswer("Do you have it?", library)).toBeUndefined();
  });
});

describe("findSavedAnswer: known defects (expected to fail until fixed)", () => {
  it("fixed (was a defect): 'open source' is not a 'How did you hear about us' question", () => {
    // Repro: findSavedAnswer("Do you have open source experience?", [heard_about]) returns the heard_about answer.
    // The heard_about intent regex matches any text containing the word "source".
    expect(findSavedAnswer("Do you have open source experience?", [library[0]])).toBeUndefined();
  });

});
