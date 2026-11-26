import { describe, expect, it } from "vitest";
import { TAILOR_THRESHOLD } from "./contracts";
import { coverage, tailorDecision, tailorGateCopy } from "./tailorGate";

const fit = (matched: number, missing: number, total?: number) => ({
  matched: Array.from({ length: matched }, (_, i) => `m${i}`), missing: Array.from({ length: missing }, (_, i) => `x${i}`), ...(total !== undefined ? { total } : {}),
});

describe("coverage", () => {
  it.each([
    [fit(3, 1), 0.75], [fit(0, 4), 0], [fit(4, 0), 1], [fit(1, 1), 0.5], [fit(2, 0, 4), 0.5],
  ] as const)("%j → %d", (f, share) => { expect(coverage(f)).toBeCloseTo(share); });
  it("is undefined without a fit or without skills", () => {
    expect(coverage(undefined)).toBeUndefined();
    expect(coverage(fit(0, 0))).toBeUndefined();
    expect(coverage(fit(0, 0, 0))).toBeUndefined();
  });
  it("is clamped to 1", () => { expect(coverage(fit(5, 0, 2))).toBe(1); });
});

describe("tailorDecision", () => {
  it("uses the contract threshold by default", () => { expect(TAILOR_THRESHOLD).toBe(0.6); });
  it.each([
    ["no fit", undefined, { tailor: false, reason: "no_description" }],
    ["no skills named", fit(0, 0), { tailor: false, reason: "no_description" }],
    ["all covered", fit(5, 0), { tailor: false, reason: "fits" }],
    ["exactly at threshold (3/5)", fit(3, 2), { tailor: false, reason: "fits" }],
    ["just under (5/9)", fit(5, 4), { tailor: true, reason: "gaps", missing: ["x0", "x1", "x2", "x3"] }],
    ["none covered", fit(0, 2), { tailor: true, reason: "gaps", missing: ["x0", "x1"] }],
  ] as const)("%s", (_n, f, expected) => { expect(tailorDecision(f)).toEqual(expected); });

  it("respects a custom threshold", () => {
    expect(tailorDecision(fit(3, 2), 0.8).tailor).toBe(true);
    expect(tailorDecision(fit(1, 3), 0.25).tailor).toBe(false);
  });
  it("threshold 0 never tailors when skills are known", () => { expect(tailorDecision(fit(0, 3), 0)).toEqual({ tailor: false, reason: "fits" }); });
  it("dedupes and trims missing skills", () => {
    const d = tailorDecision({ matched: [], missing: [" Go ", "Go", "", "Kafka"] });
    expect(d).toEqual({ tailor: true, reason: "gaps", missing: ["Go", "Kafka"] });
  });
  it("does not mutate the input", () => {
    const f = { matched: ["a"], missing: ["b", "c"] };
    tailorDecision(f);
    expect(f).toEqual({ matched: ["a"], missing: ["b", "c"] });
  });
});

describe("tailorGateCopy", () => {
  it("fits", () => {
    const c = tailorGateCopy({ tailor: false, reason: "fits" });
    expect(c.headline).toBe("Your résumé already covers this job");
    expect(c.primary).toBe("Continue");
    expect(c.secondary).toBeUndefined();
  });
  it("no description", () => { expect(tailorGateCopy({ tailor: false, reason: "no_description" }).headline).toMatch(/Not enough job detail/); });
  it("one gap is singular", () => { expect(tailorGateCopy({ tailor: true, reason: "gaps", missing: ["Go"] }).headline).toBe("1 gap — tailor a copy?"); });
  it("many gaps are plural, list at most five and offer both choices", () => {
    const c = tailorGateCopy({ tailor: true, reason: "gaps", missing: ["a", "b", "c", "d", "e", "f"] });
    expect(c.headline).toBe("6 gaps — tailor a copy?");
    expect(c.detail).toContain("a, b, c, d, e…");
    expect(c.primary).toBe("Tailor a copy");
    expect(c.secondary).toBe("Use my résumé as is");
  });
  it("tells the user to add skills only if true", () => { expect(tailorGateCopy({ tailor: true, reason: "gaps", missing: ["Go"] }).detail).toMatch(/only if they are true/); });
});
