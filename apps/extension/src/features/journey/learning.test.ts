import { describe, expect, it } from "vitest";
import { collectValues, hostOf, learnedNoteText } from "./learning";

const v = (fieldId: string, value: string) => ({ fieldId, question: `Q ${fieldId}`, value, kind: "text" as const });

describe("learning collection", () => {
  it("keeps the latest value per field", () => {
    const a = collectValues(new Map(), [v("1", "a"), v("2", "b")]);
    const b = collectValues(a, [v("1", "a2"), v("2", "b")]);
    expect([...b.values()].map((x) => x.value)).toEqual(["a2", "b"]);
  });
  it("drops a field the user cleared when replacing", () => {
    const a = collectValues(new Map(), [v("1", "a"), v("2", "b")]);
    expect([...collectValues(a, [v("1", "a")]).keys()]).toEqual(["1"]);
  });
  it("can accumulate across reads", () => {
    const a = collectValues(new Map(), [v("1", "a")]);
    expect(collectValues(a, [v("2", "b")], false).size).toBe(2);
  });
  it("ignores blank values", () => expect(collectValues(new Map(), [v("1", "  ")]).size).toBe(0));
  it.each([[1, "Saved 1 answer you typed: “Q 1”"], [3, "Saved 3 answers you typed: “Q 1”, “Q 2”…"]])("note for %i", (count, text) => {
    expect(learnedNoteText({ count, questions: ["Q 1", "Q 2", "Q 3"].slice(0, count) })).toBe(text);
  });
  it("shortens long questions", () => expect(learnedNoteText({ count: 1, questions: ["x".repeat(60)] })).toContain("…”"));
  it("host of a url", () => { expect(hostOf("https://jobs.lever.co/a")).toBe("jobs.lever.co"); expect(hostOf("nope")).toBeUndefined(); });
});
