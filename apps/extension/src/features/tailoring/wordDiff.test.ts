import { describe, expect, it } from "vitest";
import { changeRatio, wordDiff } from "./wordDiff.ts";

const join = (kinds: Array<"same" | "added" | "removed">, segments: ReturnType<typeof wordDiff>) =>
  segments.filter((s) => kinds.includes(s.kind)).map((s) => s.text).join("");

describe("wordDiff", () => {
  it("reconstructs both texts exactly", () => {
    const a = "Built reusable UI components for an internal tool.";
    const b = "Built reusable React components for an internal planning tool.";
    const segments = wordDiff(a, b);
    expect(join(["same", "removed"], segments)).toBe(a);
    expect(join(["same", "added"], segments)).toBe(b);
  });

  it("isolates changed words", () => {
    const segments = wordDiff("Led a team of engineers", "Led a small team of engineers");
    expect(segments.filter((s) => s.kind === "added").map((s) => s.text.trim())).toEqual(["small"]);
    expect(segments.some((s) => s.kind === "removed")).toBe(false);
  });

  it("keeps tokens like Node.js and C++ whole", () => {
    const segments = wordDiff("Used Node.js", "Used C++");
    expect(segments).toEqual([{ kind: "same", text: "Used " }, { kind: "removed", text: "Node.js" }, { kind: "added", text: "C++" }]);
  });

  it("handles empty inputs", () => {
    expect(wordDiff("", "New text")).toEqual([{ kind: "added", text: "New text" }]);
    expect(wordDiff("Old", "")).toEqual([{ kind: "removed", text: "Old" }]);
  });

  it("computes the share of new words", () => {
    expect(changeRatio(wordDiff("one two three four", "one two three four"))).toBe(0);
    expect(changeRatio(wordDiff("one two", "one two three four"))).toBe(0.5);
  });
});
