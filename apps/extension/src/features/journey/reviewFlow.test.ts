import { describe, expect, it } from "vitest";
import { reviewQueue, type QuestionCell, type QuestionState } from "./contracts";
import { advanced, jumpChipMessage, resolvedByUser, reviewLine, reviewReason, reviewView } from "./reviewFlow";

const cell = (fieldId: string, state: QuestionState, extra: Partial<QuestionCell> = {}): QuestionCell => ({ fieldId, question: `Q ${fieldId}`, state, ...extra });

describe("reviewQueue ordering (contract)", () => {
  it("puts required first, then check, then ai", () => {
    const q = reviewQueue([cell("a", "ai"), cell("b", "check"), cell("c", "required"), cell("d", "filled")]);
    expect(q.map((c) => c.fieldId)).toEqual(["c", "b", "a"]);
  });
  it("keeps page order within the same state", () => {
    const q = reviewQueue([cell("a", "ai"), cell("b", "required"), cell("c", "ai"), cell("d", "required"), cell("e", "check")]);
    expect(q.map((c) => c.fieldId)).toEqual(["b", "d", "e", "a", "c"]);
  });
  it.each(["empty", "filling", "filled", "file", "done"] as const)("leaves out %s", (state) => {
    expect(reviewQueue([cell("a", state)])).toEqual([]);
  });
  it("does not reorder the input array", () => {
    const cells = [cell("a", "ai"), cell("b", "required")];
    reviewQueue(cells);
    expect(cells.map((c) => c.fieldId)).toEqual(["a", "b"]);
  });
});

describe("reviewView", () => {
  const cells = [cell("0|a", "ai"), cell("0|b", "required"), cell("0|c", "check"), cell("0|d", "filled")];
  it("shows the top item and the count", () => {
    const v = reviewView(cells);
    expect(v.current?.fieldId).toBe("0|b");
    expect(v.remaining).toBe(3);
  });
  it("drops skipped fields, with or without the frame prefix", () => {
    expect(reviewView(cells, ["0|b"]).current?.fieldId).toBe("0|c");
    expect(reviewView(cells, ["b", "c"]).current?.fieldId).toBe("0|a");
  });
  it("is empty when everything is skipped or settled", () => {
    expect(reviewView(cells, ["a", "b", "c"])).toEqual({ current: undefined, remaining: 0, queue: [] });
    expect(reviewView([cell("a", "done")]).remaining).toBe(0);
  });
  it("auto-advances when the current field is resolved", () => {
    const before = reviewView(cells);
    const after = reviewView(cells.map((c) => (c.fieldId === "0|b" ? { ...c, state: "done" as const } : c)));
    expect(after.current?.fieldId).toBe("0|c");
    expect(advanced(before, after)).toBe(true);
    expect(advanced(after, after)).toBe(false);
  });
});

describe("reviewReason / reviewLine", () => {
  it.each([
    [cell("a", "required"), "Required, and there is no saved answer"],
    [cell("a", "ai"), "AI suggested this. Check it reads right"],
    [cell("a", "check", { confidence: 0.5 }), "Unsure match. Check the value"],
    [cell("a", "check", { confidence: 0.8 }), "Filled, but worth a second look"],
    [cell("a", "check"), "Filled, but worth a second look"],
    [cell("a", "filled"), "Needs a look"],
  ] as const)("%j", (c, text) => { expect(reviewReason(c)).toBe(text); });

  it("builds the one-line status", () => {
    expect(reviewLine(reviewView([cell("a", "required", { question: "Notice period" }), cell("b", "ai")]))).toBe("2 left · Next: Notice period · Required, and there is no saved answer");
  });
  it("shortens a long question", () => {
    const line = reviewLine(reviewView([cell("a", "ai", { question: "x".repeat(200) })]));
    expect(line).toContain("…");
    expect(line.length).toBeLessThan(140);
  });
  it("says all reviewed when empty", () => { expect(reviewLine(reviewView([]))).toBe("All reviewed"); });
});

describe("resolvedByUser", () => {
  const queue = [cell("0|a", "required"), cell("0|b", "ai"), cell("1|c", "check")];
  it("finds fields the user filled, matching local ids", () => {
    expect(resolvedByUser(queue, [{ fieldId: "a", question: "A", value: "Yes", kind: "choice" }, { fieldId: "1|c", question: "C", value: "x", kind: "text" }])).toEqual(["0|a", "1|c"]);
  });
  it("ignores blank values and unknown fields", () => {
    expect(resolvedByUser(queue, [{ fieldId: "a", question: "A", value: "  ", kind: "text" }, { fieldId: "zz", question: "Z", value: "x", kind: "text" }])).toEqual([]);
  });
});

describe("jumpChipMessage", () => {
  it("targets the current item with the remaining count", () => {
    expect(jumpChipMessage(reviewView([cell("0|a", "required", { question: "Notice period" }), cell("0|b", "ai")]))).toEqual({
      type: "RJF_JUMP_CHIP_ACTIVE_TAB", fieldId: "0|a", label: "Notice period", remaining: 2,
    });
  });
  it("keeps the label short", () => {
    expect(jumpChipMessage(reviewView([cell("a", "ai", { question: "y".repeat(100) })]))?.label.length).toBeLessThanOrEqual(48);
  });
  it("is undefined when nothing is left", () => { expect(jumpChipMessage(reviewView([]))).toBeUndefined(); });
});
