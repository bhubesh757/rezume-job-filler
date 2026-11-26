import { afterEach, describe, expect, it } from "vitest";
import { classifyQuestion } from "../questions";
import { excluded } from "../sensitive";
import { withRules } from "./apply";
// verdictFor (dom.ts) = classifyQuestion + excluded + withRules; dom.ts needs a page, so compose it here.
const verdictFor = (q: string, kind: string) => { const v = classifyQuestion(q, kind); return withRules(q, v.qclass === "normal" && excluded(q) ? { qclass: "sensitive" } : v); };
import { bundledRules, resetActiveRules, setActiveRules } from "./active";
import { mapFields, type ScannedField } from "../../features/autofill/chrome-api";
import testProfile from "../../../e2e/profile.json";
import type { ResumeProfile } from "@rezume/contracts";

afterEach(() => resetActiveRules());

describe("rules data is applied by the page engine (review finding 2)", () => {
  it("a remote sensitive phrase makes an otherwise normal question sensitive", () => {
    expect(verdictFor("Employee referral code", "text").qclass).toBe("normal");
    setActiveRules({ ...bundledRules(), sensitiveQuestions: [...(bundledRules().sensitiveQuestions ?? []), "referral code"] });
    expect(verdictFor("Employee referral code", "text").qclass).toBe("sensitive");
  });
  it("rules can never make a sensitive question normal", () => {
    setActiveRules({ ...bundledRules(), sensitiveQuestions: [] });
    expect(verdictFor("Do you require visa sponsorship?", "text").qclass).not.toBe("normal");
    expect(verdictFor("PAN Number", "text").qclass).not.toBe("normal");
  });
  it.each([["Notice Period (days)", "notice_period"], ["Serving notice period?", "serving_notice"], ["Total Experience (Months)", "total_experience_months"]])("%s gets intent %s", (q, intent) => {
    expect(verdictFor(q, "text").intent).toBe(intent);
  });
  it("sensitive questions carry no intent", () => {
    expect(verdictFor("Current CTC", "text").intent).toBeUndefined();
  });
  it("an intent finds the saved answer when the wording alone does not", () => {
    const answers = [{ id: "n1", question: "What is your notice period?", answer: "30 days", updatedAt: "2026-11-01T00:00:00.000Z" }];
    const field = { id: "f1", tagName: "input", inputType: "text", hasValue: false, question: "NP (in days)", label: "NP (in days)", intent: "notice_period" } as unknown as ScannedField;
    expect(mapFields([field], testProfile as unknown as ResumeProfile, answers).candidates[0]?.value).toBe("30 days");
    expect(mapFields([{ ...field, intent: undefined }], testProfile as unknown as ResumeProfile, answers).candidates).toHaveLength(0);
  });
});
