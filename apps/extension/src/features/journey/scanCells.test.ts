import { describe, expect, it } from "vitest";
import { cellsFromScan, stateAfterFill, SURE } from "./scanCells";
import { countryFor, countryLine, detectCountry, normalizeSets } from "./country";

const field = (id: string, label: string, required = false, question?: string) => ({ id, label, required, ...(question ? { question } : {}) });
const cand = (fieldId: string, extra: Partial<{ selected: boolean; confidence: number; source: "profile" | "answer" | "ai"; required: boolean }> = {}) => ({
  fieldId, label: fieldId, required: false, selected: true, value: "v", confidence: 0.95, source: "profile" as const, ...extra,
});

describe("cellsFromScan", () => {
  it("one cell per question, in page order", () => {
    const cells = cellsFromScan([field("a", "Email · email"), field("b", "Phone *", true), field("c", "Why us?")], [cand("a")], []);
    expect(cells.map((c) => [c.fieldId, c.question, c.state])).toEqual([["a", "Email", "empty"], ["b", "Phone", "required"], ["c", "Why us?", "empty"]]);
  });
  it("prefers the question text over the label", () => {
    expect(cellsFromScan([field("a", "q1 · name", false, "What is your notice period?")], [], [])[0].question).toBe("What is your notice period?");
  });
  it("carries source, confidence and required", () => {
    expect(cellsFromScan([field("a", "Email", true)], [cand("a", { source: "answer", confidence: 0.7 })], [])[0]).toEqual({ fieldId: "a", question: "Email", state: "empty", source: "answer", confidence: 0.7, required: true });
  });
  it("marks fields that already had a value as filled", () => {
    expect(cellsFromScan([field("a", "Email", true)], [], [{ fieldId: "a", reason: "Field already contains a value" }])[0].state).toBe("filled");
  });
  it("adds upload fields as file cells", () => {
    const cells = cellsFromScan([field("a", "Email")], [], [], [{ id: "f", label: "Résumé/CV", required: true }]);
    expect(cells[1]).toEqual({ fieldId: "f", question: "Résumé/CV", state: "file", required: true });
  });
  it("does not duplicate ids", () => {
    expect(cellsFromScan([field("a", "A"), field("a", "A")], [], [], [{ id: "a", label: "A", required: false }])).toHaveLength(1);
  });
  it("names an unlabelled field", () => { expect(cellsFromScan([field("a", "")], [], [])[0].question).toBe("Question"); });
});

describe("stateAfterFill", () => {
  it.each([
    [{ source: "profile", confidence: 0.95 }, true, false, "filled"],
    [{ source: "answer", confidence: SURE }, true, false, "filled"],
    [{ source: "profile", confidence: 0.7 }, true, false, "check"],
    [{ source: "ai", confidence: 0.99 }, true, false, "ai"],
    [{ source: "profile", confidence: 0.95 }, false, false, "check"],
    [{ source: "profile", confidence: 0.95 }, false, true, "required"],
  ] as const)("%j ok=%s required=%s → %s", (c, ok, required, state) => { expect(stateAfterFill(c, ok, required)).toBe(state); });
});

describe("country", () => {
  it.each([
    [{ location: "Bengaluru, Karnataka" }, "IN"], [{ location: "Remote - India" }, "IN"], [{ location: "London, UK" }, "GB"], [{ location: "Toronto" }, "CA"],
    [{ description: "We are hiring in Hyderabad." }, "IN"], [{ url: "https://careers.example.co.in/job/1" }, "IN"], [{ url: "https://jobs.example.com/1" }, undefined], [undefined, undefined],
  ] as const)("detectCountry(%j) → %s", (job, code) => { expect(detectCountry(job)).toBe(code); });

  const IN = { country: "IN", phoneCode: "+91", answers: {}, updatedAt: "x" };
  const US = { country: "US", phoneCode: "+1", answers: {}, updatedAt: "x" };
  it("normalizes arrays and records, dropping junk", () => {
    expect(normalizeSets([IN, { country: "india" }, null]).map((s) => s.country)).toEqual(["IN"]);
    expect(normalizeSets({ IN, US }).map((s) => s.country)).toEqual(["IN", "US"]);
    expect(normalizeSets("x")).toEqual([]);
  });
  it("uses the job's country when there is a set for it", () => { expect(countryFor({ location: "Pune" }, [US, IN])).toEqual({ country: "IN", name: "India", phoneCode: "+91", hasAnswers: true }); });
  it("uses the only set when the job says nothing", () => { expect(countryFor({ location: "" }, [US])?.country).toBe("US"); });
  it("reports the job's country without a set", () => { expect(countryFor({ location: "Berlin" }, [IN])).toEqual({ country: "DE", name: "Germany", hasAnswers: false }); });
  it("is undefined with nothing to go on", () => { expect(countryFor({}, [IN, US])).toBeUndefined(); });
  it.each([
    [{ country: "IN", name: "India", phoneCode: "+91", hasAnswers: true }, "Filling for India (+91)"],
    [{ country: "US", name: "United States", hasAnswers: true }, "Filling for United States"],
    [{ country: "DE", name: "Germany", hasAnswers: false }, "Job in Germany · no answer set yet"],
    [undefined, "Country not stated"],
  ] as const)("countryLine %#", (choice, text) => { expect(countryLine(choice)).toBe(text); });
});
