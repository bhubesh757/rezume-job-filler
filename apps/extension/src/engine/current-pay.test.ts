import { describe, expect, it } from "vitest";
import { classifyQuestion } from "./questions";
import { excluded } from "./sensitive";
import { classifyQuestion as botClass } from "../features/bot/classify";
import { learnFromUserValues } from "../features/autofill/learn";
import type { BotField } from "../features/bot/classify";

const CURRENT = ["CTC", "What is your CTC?", "CTC (current)", "Total CTC", "Fixed CTC", "CTC in LPA", "Salary (current)", "Present CTC", "Last drawn CTC", "Current Annual CTC"];
const EXPECTED = ["Expected CTC", "ECTC", "Expected salary (LPA)", "Desired compensation"];

describe("current pay is never filled, reported or learned (review finding 1)", () => {
  it.each(CURRENT)("engine classes %s as sensitive and excludes it", (q) => {
    expect(classifyQuestion(q).qclass).not.toBe("normal");
    expect(excluded(q)).toBe(true);
  });
  it.each(CURRENT)("Autopilot classes %s as sensitive", (q) => {
    expect(botClass({ question: q, label: q, inputType: "text", kind: "text" } as unknown as BotField)).not.toBe("normal");
  });
  it.each(EXPECTED)("%s stays a normal question everywhere", (q) => {
    expect(classifyQuestion(q).qclass).toBe("normal");
    expect(excluded(q)).toBe(false);
    expect(botClass({ question: q, label: q, inputType: "text", kind: "text" } as unknown as BotField)).toBe("normal");
  });
  it("learning skips every current-pay value and keeps the expected one", () => {
    const values = [...CURRENT, "Expected CTC"].map((question, i) => ({ fieldId: `f${i}`, question, value: "12 LPA", kind: "text" as const }));
    const r = learnFromUserValues([], values, "2026-11-26T00:00:00.000Z");
    expect(r.saved.map((s) => s.question)).toEqual(["Expected CTC"]);
    expect(r.skipped.filter((s) => s.reason === "sensitive")).toHaveLength(CURRENT.length);
  });
  it.each(["Are you open to Pan India relocation?", "Willing to work PAN India?"])("Autopilot can answer %s", (q) => {
    expect(botClass({ question: q, label: q, inputType: "text", kind: "text" } as unknown as BotField)).toBe("normal");
  });
});
