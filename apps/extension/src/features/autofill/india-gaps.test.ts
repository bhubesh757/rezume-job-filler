import { describe, expect, it } from "vitest";
import { findSavedAnswer, isSensitiveQuestion } from "./corrections";

describe("Indian form wordings (Keka / Darwinbox / Naukri) in saved answers", () => {
  it.each(["PAN No.", "PAN", "PAN Number", "Your PAN card", "UAN", "UAN Number", "EPF number", "ESIC No", "IFSC code", "Current CTC", "Current Annual CTC", "Current Fixed CTC", "CCTC (in LPA)", "Current package"])("%s is never filled or learned", (q) => {
    expect(isSensitiveQuestion(q)).toBe(true);
  });
  it.each(["Expected CTC", "Notice period", "Preferred location", "Are you open to pan-India relocation?", "Total experience"])("%s stays fillable", (q) => {
    expect(isSensitiveQuestion(q)).toBe(false);
  });
  const answers = [{ id: "e1", question: "Expected CTC", answer: "18 LPA", updatedAt: "2026-11-01T00:00:00.000Z" }];
  it.each(["ECTC", "Expected Annual CTC", "Expected CTC (LPA)", "expected yearly ctc", "What is your expected CTC?"])("%s finds the saved Expected CTC", (q) => {
    expect(findSavedAnswer(answers, q)?.answer.answer).toBe("18 LPA");
  });
  it("Current Annual CTC never reuses the expected answer", () => {
    expect(findSavedAnswer(answers, "Current Annual CTC")).toBeUndefined();
  });
});

describe("review fixes: any current-pay wording is sensitive; PAN India is not", () => {
  it.each(["CTC", "What is your CTC?", "CTC (current)", "Total CTC", "Fixed CTC", "CTC in LPA", "Salary (current)", "Present CTC", "Last drawn CTC", "Last drawn salary", "Current package (LPA)"])("%s is sensitive", (q) => {
    expect(isSensitiveQuestion(q)).toBe(true);
  });
  it.each(["Expected CTC", "ECTC", "Expected salary", "Desired compensation", "Salary expectations", "Are you open to Pan India relocation?", "Willing to work PAN India?", "Peter Pan"])("%s stays fillable", (q) => {
    expect(isSensitiveQuestion(q)).toBe(false);
  });
  it.each(["PAN", "PAN No.", "PAN Number", "PAN card details", "Permanent Account Number"])("%s is still blocked", (q) => {
    expect(isSensitiveQuestion(q)).toBe(true);
  });
});
