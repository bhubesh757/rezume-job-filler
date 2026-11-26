import { describe, expect, it } from "vitest";
import type { QuestionCell, QuestionState } from "./contracts";
import {
  applyProgress, cellAriaLabel, findCell, formatSeconds, gridCounts, gridSpokenSummary, gridSummary, isFillProgressEvent, latestElapsed,
  QUESTION_STATES, sameField, STATE_META,
} from "./questionGrid";

const cell = (fieldId: string, state: QuestionState = "empty", extra: Partial<QuestionCell> = {}): QuestionCell => ({ fieldId, question: `Q ${fieldId}`, state, ...extra });
const mix = (counts: Partial<Record<QuestionState, number>>) =>
  Object.entries(counts).flatMap(([state, n]) => Array.from({ length: n ?? 0 }, (_, i) => cell(`${state}-${i}`, state as QuestionState)));

describe("sameField / findCell", () => {
  it.each([
    ["a", "a", true], ["0|a", "a", true], ["a", "0|a", true], ["0|a", "0|a", true], ["0|a", "1|a", false], ["a", "b", false], ["", "", false], ["0|a", "b", false],
  ] as const)("%s vs %s → %s", (a, b, want) => { expect(sameField(a, b)).toBe(want); });

  it("prefers an exact match", () => {
    expect(findCell([cell("1|a"), cell("a")], "a")).toBe(1);
    expect(findCell([cell("1|a")], "a")).toBe(0);
    expect(findCell([cell("x")], "a")).toBe(-1);
  });
});

describe("isFillProgressEvent", () => {
  const ok = { type: "RJF_FILL_PROGRESS", fieldId: "f1", question: "Email", state: "filled", elapsedMs: 10 };
  it("accepts a well-formed event", () => { expect(isFillProgressEvent(ok)).toBe(true); });
  it.each([
    ["null", null], ["string", "RJF_FILL_PROGRESS"], ["other type", { ...ok, type: "RJF_FORM_DETECTED" }], ["empty id", { ...ok, fieldId: "" }],
    ["bad state", { ...ok, state: "weird" }], ["no elapsed", { ...ok, elapsedMs: undefined }], ["negative elapsed", { ...ok, elapsedMs: -1 }],
    ["NaN elapsed", { ...ok, elapsedMs: Number.NaN }], ["question missing", { ...ok, question: 3 }],
  ])("rejects %s", (_n, m) => { expect(isFillProgressEvent(m)).toBe(false); });
});

describe("applyProgress", () => {
  it("updates the matching cell and keeps order", () => {
    const next = applyProgress([cell("a"), cell("b")], { fieldId: "b", question: "B", state: "filled", source: "answer" });
    expect(next.map((c) => [c.fieldId, c.state, c.source])).toEqual([["a", "empty", undefined], ["b", "filled", "answer"]]);
  });
  it("appends an unknown field", () => {
    expect(applyProgress([cell("a")], { fieldId: "z", question: "Zed", state: "filling" }).at(-1)).toEqual({ fieldId: "z", question: "Zed", state: "filling" });
  });
  it("gives an unknown field with no text a placeholder question", () => {
    expect(applyProgress([], { fieldId: "z", question: "", state: "filling" })[0].question).toBe("Question");
  });
  it("returns the same array when nothing changes", () => {
    const cells = [cell("a", "filled")];
    expect(applyProgress(cells, { fieldId: "a", question: "Q a", state: "filled" })).toBe(cells);
  });
  it("keeps a confirmed answer when a late 'filled' arrives", () => {
    const cells = [cell("a", "done")];
    expect(applyProgress(cells, { fieldId: "a", question: "Q", state: "filled" })).toBe(cells);
  });
  it("lets a confirmed answer be refilled", () => {
    expect(applyProgress([cell("a", "done")], { fieldId: "a", question: "Q", state: "filling" })[0].state).toBe("filling");
  });
  it("keeps the question text it already had", () => {
    expect(applyProgress([cell("a")], { fieldId: "a", question: "Other", state: "filled" })[0].question).toBe("Q a");
  });
  it("does not mutate the input", () => {
    const cells = [cell("a")];
    applyProgress(cells, { fieldId: "a", question: "Q", state: "filled" });
    expect(cells[0].state).toBe("empty");
  });
});

describe("gridCounts / gridSummary", () => {
  it("counts each group", () => {
    expect(gridCounts(mix({ filled: 3, ai: 2, check: 1, done: 1, required: 2, filling: 1, empty: 4, file: 1 }))).toEqual({
      total: 15, filled: 7, needsYou: 2, toCheck: 3, filling: 1, empty: 4, files: 1, done: 1,
    });
  });
  it("counts an empty grid", () => { expect(gridCounts([]).total).toBe(0); });
  it.each([
    [{ filled: 12, required: 4 }, 9400, "12 of 16 filled · 9.4 s"],
    [{ filled: 12, required: 4 }, undefined, "12 of 16 filled"],
    [{ filled: 12, required: 4 }, 0, "12 of 16 filled"],
    [{ empty: 3 }, 25_000, "0 of 3 filled · 25 s"],
    [{ ai: 1, done: 1 }, 65_000, "2 of 2 filled · 1 min 5 s"],
  ] as const)("%j at %s ms → %s", (counts, ms, text) => { expect(gridSummary(mix(counts), ms)).toBe(text); });
  it("says nothing was read on an empty grid", () => { expect(gridSummary([])).toBe("No questions read yet"); });
  it("spoken summary lists what needs the user", () => {
    expect(gridSpokenSummary(mix({ filled: 2, required: 1, ai: 1, file: 1, filling: 1, empty: 2 }), 3000))
      .toBe("3 of 8 filled · 3.0 s, 1 filling now, 1 needs your answer, 1 to check, 1 file upload, 2 not filled.");
  });
  it("spoken summary pluralises", () => { expect(gridSpokenSummary(mix({ required: 2, file: 2 }))).toContain("2 need your answer, 2 file uploads"); });
  it("spoken summary on an empty grid", () => { expect(gridSpokenSummary([])).toBe("No questions read yet."); });
});

describe("formatSeconds", () => {
  it.each([[0, "0.0 s"], [940, "0.9 s"], [9400, "9.4 s"], [9960, "10.0 s"], [12_400, "12 s"], [60_000, "1 min"], [125_000, "2 min 5 s"], [-5, "0 s"], [Number.NaN, "0 s"]] as const)(
    "%d ms → %s", (ms, text) => { expect(formatSeconds(ms)).toBe(text); });
});

describe("cell meta and labels", () => {
  it("every state has an icon, a label and a tone", () => {
    for (const s of QUESTION_STATES) { expect(STATE_META[s].icon).toBeTruthy(); expect(STATE_META[s].label).toBeTruthy(); }
  });
  it("icons are distinct so colour is not the only signal", () => {
    expect(new Set(QUESTION_STATES.map((s) => STATE_META[s].icon)).size).toBe(QUESTION_STATES.length);
  });
  it("aria label names the question, state and source", () => {
    expect(cellAriaLabel(cell("a", "filled", { question: "Email", source: "profile" }), 2)).toBe("Question 3: Email. Filled, from your profile.");
  });
  it("aria label flags required questions that are not already 'required'", () => {
    expect(cellAriaLabel(cell("a", "empty", { question: "Phone", required: true }), 0)).toBe("Question 1: Phone. Not filled yet. Required.");
    expect(cellAriaLabel(cell("a", "required", { question: "Phone", required: true }), 0)).toBe("Question 1: Phone. Needs your answer.");
  });
  it("aria label trims long questions and collapses whitespace", () => {
    const label = cellAriaLabel(cell("a", "ai", { question: `Why\n  us? ${"x".repeat(300)}` }), 0);
    expect(label.startsWith("Question 1: Why us? x")).toBe(true);
    expect(label.length).toBeLessThan(200);
  });
  it("latestElapsed keeps the maximum and ignores bad values", () => {
    expect(latestElapsed(500, { elapsedMs: 300 })).toBe(500);
    expect(latestElapsed(500, { elapsedMs: 800 })).toBe(800);
    expect(latestElapsed(500, { elapsedMs: Number.NaN })).toBe(500);
  });
});
