import { describe, expect, it } from "vitest";
import { badgeText, type BadgeSource, type MarkKind } from "../features/journey/contracts";
import { BADGE_SOURCES, MARK_KINDS, SURE, badgeLabel, chipArrow, chipText, cleanSource, markLook, markText, normalizeMarks, progressState } from "./marks";

const SOURCES: Array<BadgeSource | undefined> = [undefined, ...BADGE_SOURCES];
const grid = MARK_KINDS.flatMap((kind) => SOURCES.map((source) => [kind, source ?? "none"] as const));

describe("badge text matches the v0.12 contract (kind × source)", () => {
  it.each(grid)("%s / %s", (kind, s) => {
    const source = s === "none" ? undefined : (s as BadgeSource);
    expect(markText({ kind, source })).toBe(badgeText({ kind, source }));
    expect(badgeLabel({ kind, source })).toBe(`${markLook({ kind, source }).icon} ${badgeText({ kind, source })}`);
  });
});

describe("badge looks", () => {
  it("every kind has its own colours and icon", () => {
    const looks = MARK_KINDS.map((kind) => markLook({ kind }));
    expect(new Set(looks.map((l) => l.background)).size).toBe(MARK_KINDS.length);
    expect(new Set(looks.map((l) => l.color)).size).toBe(MARK_KINDS.length);
    expect(new Set(looks.map((l) => l.icon)).size).toBe(MARK_KINDS.length);
  });
  it.each(MARK_KINDS)("%s look is complete and uses hex colours", (kind) => {
    const look = markLook({ kind });
    for (const c of [look.color, look.background, look.border]) expect(c).toMatch(/^#[0-9a-f]{6}$/i);
    expect(look.icon.length).toBeGreaterThan(0);
  });
  it("an AI-suggested fill looks different from a profile fill", () => {
    expect(markLook({ kind: "filled", source: "ai" }).background).not.toBe(markLook({ kind: "filled", source: "profile" }).background);
    expect(markLook({ kind: "filled", source: "ai" }).borderStyle).toBe("dashed");
  });
  it("a sure fill has a solid edge", () => expect(markLook({ kind: "filled", confidence: 0.95 }).borderStyle).toBe("solid"));
  it("an unsure fill has a dashed edge, same colours", () => {
    const unsure = markLook({ kind: "filled", confidence: 0.7 });
    expect(unsure.borderStyle).toBe("dashed");
    expect(unsure.background).toBe(markLook({ kind: "filled" }).background);
  });
  it("confidence does not change other kinds", () => expect(markLook({ kind: "required", confidence: 0.1 })).toEqual(markLook({ kind: "required" })));
  it("check is dashed, needs is solid", () => {
    expect(markLook({ kind: "check" }).borderStyle).toBe("dashed");
    expect(markLook({ kind: "needs" }).borderStyle).toBe("solid");
  });
  it("wording is our own (no copied competitor labels)", () => {
    for (const [kind, s] of grid) expect(markText({ kind, source: s === "none" ? undefined : (s as BadgeSource) })).not.toMatch(/rezifi|autofilled by/i);
  });
});

describe("normalizeMarks (RJF_MARK_FIELDS payloads)", () => {
  const cases: Array<[string, unknown, unknown]> = [
    ["v0.11 filled item", [{ fieldId: "rjf-1", kind: "filled" }], [{ fieldId: "rjf-1", kind: "filled" }]],
    ["v0.11 needs item", [{ fieldId: "rjf-2", kind: "needs" }], [{ fieldId: "rjf-2", kind: "needs" }]],
    ["v0.12 item with source and confidence", [{ fieldId: "a", kind: "filled", source: "answer", confidence: 0.8 }], [{ fieldId: "a", kind: "filled", source: "answer", confidence: 0.8 }]],
    ["required kind", [{ fieldId: "a", kind: "required" }], [{ fieldId: "a", kind: "required" }]],
    ["done kind with user source", [{ fieldId: "a", kind: "done", source: "user" }], [{ fieldId: "a", kind: "done", source: "user" }]],
    ["unknown kind dropped", [{ fieldId: "a", kind: "maybe" }], []],
    ["missing id dropped", [{ kind: "filled" }], []],
    ["blank id dropped", [{ fieldId: "  ", kind: "filled" }], []],
    ["numeric id dropped", [{ fieldId: 7, kind: "filled" }], []],
    ["unknown source ignored", [{ fieldId: "a", kind: "filled", source: "magic" }], [{ fieldId: "a", kind: "filled" }]],
    ["confidence clamped high", [{ fieldId: "a", kind: "check", confidence: 4 }], [{ fieldId: "a", kind: "check", confidence: 1 }]],
    ["confidence clamped low", [{ fieldId: "a", kind: "check", confidence: -1 }], [{ fieldId: "a", kind: "check", confidence: 0 }]],
    ["NaN confidence ignored", [{ fieldId: "a", kind: "check", confidence: Number.NaN }], [{ fieldId: "a", kind: "check" }]],
    ["string confidence ignored", [{ fieldId: "a", kind: "check", confidence: "0.5" }], [{ fieldId: "a", kind: "check" }]],
    ["last mark for a field wins", [{ fieldId: "a", kind: "filled" }, { fieldId: "b", kind: "needs" }, { fieldId: "a", kind: "done" }], [{ fieldId: "b", kind: "needs" }, { fieldId: "a", kind: "done" }]],
    ["junk entries skipped", [null, 3, "x", { fieldId: "a", kind: "needs" }], [{ fieldId: "a", kind: "needs" }]],
    ["not an array", { fieldId: "a", kind: "filled" }, []],
    ["undefined payload", undefined, []],
  ];
  it.each(cases)("%s", (_name, input, want) => expect(normalizeMarks(input)).toEqual(want));
  it("caps a flood of items", () => expect(normalizeMarks(Array.from({ length: 900 }, (_, i) => ({ fieldId: `f${i}`, kind: "filled" }))).length).toBe(500));
});

describe("jump chip text", () => {
  const cases: Array<[string, string, number, string, string]> = [
    ["label and count", "Notice period", 3, "↑", "↑ Notice period · 3 left"],
    ["one left", "Email", 1, "↓", "↓ Email · 1 left"],
    ["zero leaves the count out", "Email", 0, "↑", "↑ Email"],
    ["negative leaves the count out", "Email", -2, "↑", "↑ Email"],
    ["fraction floors", "Email", 2.7, "→", "→ Email · 2 left"],
    ["NaN leaves the count out", "Email", Number.NaN, "↑", "↑ Email"],
    ["required star trimmed", "Phone *", 2, "↑", "↑ Phone · 2 left"],
    ["whitespace squashed", "  Why   us?\n", 1, "↑", "↑ Why us? · 1 left"],
    ["empty label gets a fallback", "   ", 4, "↑", "↑ Next question · 4 left"],
  ];
  it.each(cases)("%s", (_n, label, remaining, arrow, want) => expect(chipText(label, remaining, arrow)).toBe(want));
  it("long labels are cut to 40 characters with an ellipsis", () => {
    const text = chipText("What motivates you to apply for this particular position at our company?", 2);
    expect(text).toMatch(/^↑ .{39}… · 2 left$/u);
  });
  it("defaults to the up arrow", () => expect(chipText("Email", 1)).toBe("↑ Email · 1 left"));
});

describe("jump chip arrow", () => {
  const cases: Array<[string, number, number, string]> = [
    ["above the viewport", -300, -260, "↑"],
    ["just above (bottom at 0)", -40, 0, "↑"],
    ["below the viewport", 950, 990, "↓"],
    ["starting exactly at the bottom edge", 900, 940, "↓"],
    ["in view", 200, 240, "→"],
    ["partly above", -10, 30, "→"],
  ];
  it.each(cases)("%s", (_n, top, bottom, want) => expect(chipArrow(top, bottom, 900)).toBe(want));
});

describe("fill progress state", () => {
  const cases: Array<[string, { source?: BadgeSource; confidence?: number }, boolean, boolean, string]> = [
    ["profile fill", { source: "profile" }, true, false, "filled"],
    ["saved answer", { source: "answer" }, true, false, "filled"],
    ["no source", {}, true, false, "filled"],
    ["AI value", { source: "ai" }, true, false, "ai"],
    ["AI value even when sure", { source: "ai", confidence: 0.99 }, true, false, "ai"],
    ["unsure value", { source: "profile", confidence: 0.7 }, true, false, "check"],
    ["sure value", { source: "profile", confidence: SURE }, true, false, "filled"],
    ["failed optional", { source: "profile" }, false, false, "check"],
    ["failed required", { source: "profile" }, false, true, "required"],
    ["failed AI required", { source: "ai" }, false, true, "required"],
  ];
  it.each(cases)("%s", (_n, item, ok, required, want) => expect(progressState(item, ok, required)).toBe(want));
});

describe("cleanSource", () => {
  it.each(BADGE_SOURCES)("keeps %s", (s) => expect(cleanSource(s)).toBe(s));
  it.each([["unknown", "llm"], ["number", 3], ["undefined", undefined]] as const)("drops %s", (_n, v) => expect(cleanSource(v)).toBeUndefined());
});

// Exhaustiveness guard: a new MarkKind in the contract must get a look here.
const _kinds: Record<MarkKind, true> = { filled: true, needs: true, check: true, done: true, required: true };
it("MARK_KINDS covers the contract", () => expect([...MARK_KINDS].sort()).toEqual(Object.keys(_kinds).sort()));
