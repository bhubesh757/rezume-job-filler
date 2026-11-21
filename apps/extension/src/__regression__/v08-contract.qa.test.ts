// v0.8 contract tests (acceptance area 6). These target modules agent 1 is adding in parallel:
//   features/autofill/page-nav.ts  (classifyNavButton(label: string): NavKind)
//   features/autofill/corrections.ts (isSensitiveQuestion, meaningKey, findSavedAnswer, recordCorrection, markWrong)
// Modules are imported inside each test, so this file loads now; while a module is missing its tests FAIL
// (they do not skip) and will pass once the integrator merges agent 1's work.
import { describe, expect, it } from "vitest";
import { DEFAULT_AUTO_CONTINUE, CORRECTION_MIN_SCORE } from "../features/autofill/contracts.ts";
import type { SavedAnswer } from "../features/autofill/chrome-api.ts";

async function loadNav(): Promise<{ classifyNavButton: (label: string) => string }> {
  // @ts-ignore: page-nav.ts is created by the v0.8 integration.
  return await import("../features/autofill/page-nav.ts");
}

async function loadCorrections(): Promise<any> {
  // @ts-ignore: corrections.ts is created by the v0.8 integration.
  return await import("../features/autofill/corrections.ts");
}

const NOW = "2026-11-22T10:00:00.000Z";
const saved = (id: string, question: string, answer: string): SavedAnswer => ({ id, question, answer, updatedAt: "2026-11-01T00:00:00.000Z" });

describe("v0.8 contract constants (exist today)", () => {
  it("auto-continue is off by default", () => {
    expect(DEFAULT_AUTO_CONTINUE).toBe(false);
  });

  it("the correction match threshold is 0.8", () => {
    expect(CORRECTION_MIN_SCORE).toBe(0.8);
  });
});

describe("page-nav: classifyNavButton says 'next' for moving to the following page", () => {
  it.each([
    ["Next"],
    ["NEXT"],
    ["next"],
    ["Continue"],
    ["continue"],
    ["Save and continue"],
    ["Save & continue"],
    ["Proceed"],
    ["Next step"],
    ["Next →"],
    ["Continue ›"],
    ["  Next  "],
  ])("%j is next", async (label) => {
    const { classifyNavButton } = await loadNav();
    expect(classifyNavButton(label)).toBe("next");
  });
});

describe("page-nav: classifyNavButton says 'submit' for anything that sends the application", () => {
  it.each([
    ["Submit"],
    ["Submit application"],
    ["Submit your application"],
    ["Apply"],
    ["Apply now"],
    ["Send"],
    ["Send application"],
    ["Finish"],
    ["Continue to submit"],
    ["Confirm and submit"],
  ])("%j is submit", async (label) => {
    const { classifyNavButton } = await loadNav();
    expect(classifyNavButton(label)).toBe("submit");
  });
});

describe("page-nav: everything else is 'other'", () => {
  it.each([
    ["Back"],
    ["Previous"],
    ["Cancel"],
    ["Upload"],
    ["Choose file"],
    ["Save draft"],
    ["Close"],
    ["Add another"],
  ])("%j is other", async (label) => {
    const { classifyNavButton } = await loadNav();
    expect(classifyNavButton(label)).toBe("other");
  });
});

describe("corrections: sensitive questions are never learned or reused", () => {
  it.each([
    ["Enter the one-time code sent to your phone"],
    ["Verification code"],
    ["Enter your 2FA code"],
    ["Passport number"],
    ["Social Security number"],
    ["Bank account number"],
    ["Credit card number"],
  ])("%j is sensitive", async (question) => {
    const { isSensitiveQuestion } = await loadCorrections();
    expect(isSensitiveQuestion(question)).toBe(true);
  });

  it.each([
    ["Years of experience"],
    ["Notice period"],
    ["Expected salary"],
    ["Email address"],
    ["Mobile number"],
  ])("%j is not sensitive", async (question) => {
    const { isSensitiveQuestion } = await loadCorrections();
    expect(isSensitiveQuestion(question)).toBe(false);
  });

  it("a sensitive question is refused by recordCorrection and gets no saved answer", async () => {
    const { recordCorrection, findSavedAnswer } = await loadCorrections();
    const before: SavedAnswer[] = [];
    const after = recordCorrection(before, { question: "Passport number", corrected: "X1234567", source: "answer" }, NOW);
    expect(after).toEqual([]);
    expect(findSavedAnswer([saved("p", "Passport number", "X1234567")], "Passport number")).toBeUndefined();
  });
});

describe("corrections: meaning-based matching", () => {
  it.each([
    ["Mobile number", "Phone number"],
    ["E-mail", "Email address"],
    ["notice period (weeks)", "What is your notice period?"],
    ["Years of experience", "Experience years"],
  ])("question %j finds the saved answer for %j", async (question, savedQuestion) => {
    const { findSavedAnswer } = await loadCorrections();
    const hit = findSavedAnswer([saved("s", savedQuestion, "saved value")], question);
    expect(hit?.answer.answer).toBe("saved value");
    expect(hit?.score).toBeGreaterThanOrEqual(CORRECTION_MIN_SCORE);
  });

  it("'Expected salary' does not match a saved 'Current salary' answer", async () => {
    const { findSavedAnswer } = await loadCorrections();
    expect(findSavedAnswer([saved("c", "Current salary", "120000")], "Expected salary")).toBeUndefined();
  });

  it("an unrelated question matches nothing", async () => {
    const { findSavedAnswer } = await loadCorrections();
    expect(findSavedAnswer([saved("n", "What is your notice period?", "30 days")], "Favourite colour")).toBeUndefined();
  });

  it.each([
    ["Mobile number", "Phone number"],
    ["E-mail", "Email address"],
  ])("meaningKey of %j is the same as for %j", async (a, b) => {
    const { meaningKey } = await loadCorrections();
    expect(meaningKey(a)).toBe(meaningKey(b));
  });

  it("meaningKey ignores case and punctuation", async () => {
    const { meaningKey } = await loadCorrections();
    expect(meaningKey("E-MAIL ADDRESS!")).toBe(meaningKey("e-mail address"));
  });
});

describe("corrections: recording and forgetting", () => {
  it("a new correction is added with its corrected value", async () => {
    const { recordCorrection } = await loadCorrections();
    const out = recordCorrection([], { question: "Notice period", corrected: "2 weeks", source: "profile" }, NOW);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ answer: "2 weeks", updatedAt: NOW });
  });

  it("a correction to a question with the same meaning updates the existing answer", async () => {
    const { recordCorrection } = await loadCorrections();
    const existing = [saved("phone", "Phone number", "+1 555 010 0000")];
    const out = recordCorrection(existing, { question: "Mobile number", corrected: "+1 555 010 0199", source: "answer" }, NOW);
    expect(out).toHaveLength(1);
    expect(out[0].answer).toBe("+1 555 010 0199");
  });

  it.each([["   "], [""]])("an empty correction %j changes nothing", async (corrected) => {
    const { recordCorrection } = await loadCorrections();
    const existing = [saved("phone", "Phone number", "+1 555 010 0000")];
    expect(recordCorrection(existing, { question: "Mobile number", corrected, source: "answer" }, NOW)).toEqual(existing);
  });

  it("recordCorrection does not change the list it was given", async () => {
    const { recordCorrection } = await loadCorrections();
    const existing = [saved("phone", "Phone number", "old")];
    const snapshot = JSON.stringify(existing);
    recordCorrection(existing, { question: "Mobile number", corrected: "new", source: "answer" }, NOW);
    expect(JSON.stringify(existing)).toBe(snapshot);
  });

  it("markWrong removes the saved answer that means the same thing", async () => {
    const { markWrong } = await loadCorrections();
    const out = markWrong([saved("mail", "Email address", "old@example.test"), saved("n", "Notice period", "30 days")], "E-mail");
    expect(out.map((a: SavedAnswer) => a.id)).toEqual(["n"]);
  });

  it("markWrong leaves unrelated answers alone", async () => {
    const { markWrong } = await loadCorrections();
    const existing = [saved("n", "Notice period", "30 days")];
    expect(markWrong(existing, "Expected salary")).toEqual(existing);
  });
});
