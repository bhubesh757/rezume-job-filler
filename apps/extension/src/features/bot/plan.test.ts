// Question classes and the per-page plan: what Autopilot writes, and what it leaves to the person.
import { describe, expect, it } from "vitest";
import { createSampleProfile } from "../resume/storage.ts";
import { DEFAULT_AUTOPILOT_SETTINGS } from "./contracts.ts";
import { classifyQuestion, declarationKind, findStandingAnswer, pickAgree, pickDecline, type BotField } from "./classify.ts";
import { planPage, TICK_VALUE } from "./plan.ts";
import { normalizeSettings, upsertHistory } from "./store.ts";

const f = (question: string, extra: Partial<BotField> = {}): BotField => ({ id: question, label: question, question, inputType: "text", kind: "text", required: true, hasValue: false, ...extra });
const box = (question: string, extra: Partial<BotField> = {}) => f(question, { kind: "checkbox", inputType: "checkbox", ...extra });
const answer = (question: string, value: string) => ({ id: question, question, answer: value, updatedAt: "2026-01-01T00:00:00Z" });

describe("classifyQuestion", () => {
  it.each([
    ["Password", "secret"], ["Social Security Number", "secret"], ["Aadhaar number", "secret"], ["Card number", "secret"],
    ["Are you legally authorized to work in the United States?", "sensitive"], ["Will you require visa sponsorship?", "sensitive"],
    ["What is your current salary?", "sensitive"], ["Have you ever been convicted of a felony?", "sensitive"],
    ["Gender", "eeo"], ["Are you Hispanic or Latino?", "eeo"], ["Veteran status", "eeo"], ["Disability status", "eeo"],
    ["First name", "normal"], ["Why do you want to join us?", "normal"], ["Expected salary", "normal"],
  ])("%s → %s", (q, want) => expect(classifyQuestion(f(q))).toBe(want));
  it("checkboxes: declarations vs marketing", () => {
    expect(classifyQuestion(box("I certify that my answers are true and complete"))).toBe("declaration");
    expect(classifyQuestion(box("I agree to the privacy policy"))).toBe("declaration");
    expect(classifyQuestion(box("Keep me updated about future opportunities"))).toBe("marketing");
  });
  it("the engine's hint wins", () => expect(classifyQuestion(f("First name", { qclass: "eeo" }))).toBe("eeo"));
});

describe("declarationKind / pickAgree / pickDecline", () => {
  it.each([
    ["I certify the information is true and complete", "truthfulness"],
    ["I consent to the processing of my personal data per the privacy notice", "dataProcessing"],
    ["I consent to the use of my voluntary self-identification answers", "demographicProcessing"],
    ["I agree to receive job alerts", "marketing"],
    ["I agree to the arbitration agreement", "other"],
  ])("%s → %s", (q, want) => expect(declarationKind(box(q))).toBe(want));
  it("pickAgree takes the single agreeing option", () => {
    expect(pickAgree(["Yes, I agree", "No, I do not agree"])).toBe("Yes, I agree");
    expect(pickAgree(["Maybe"])).toBeUndefined();
  });
  it("pickDecline finds the decline option", () => {
    expect(pickDecline(["Male", "Female", "I don't wish to answer"])).toBe("I don't wish to answer");
    expect(pickDecline(["Male", "Female"])).toBeUndefined();
  });
});

describe("findStandingAnswer", () => {
  const answers = [answer("Do you need sponsorship?", "No"), answer("Are you authorized to work here?", "Yes")];
  it("matches by topic, never across topics", () => {
    expect(findStandingAnswer(answers, f("Will you now or in the future require visa sponsorship?", { kind: "radio", options: ["Yes", "No"] }))?.value).toBe("No");
    expect(findStandingAnswer(answers, f("Are you legally authorized to work in Canada?", { kind: "radio", options: ["Yes", "No"] }))?.value).toBe("Yes");
    expect(findStandingAnswer(answers, f("Have you been convicted of a crime?"))).toBeUndefined();
  });
  it("needs a matching option on choice fields", () => {
    expect(findStandingAnswer(answers, f("Require sponsorship?", { kind: "select", options: ["Required", "Not required"] }))).toBeUndefined();
  });
});

describe("planPage", () => {
  const ctx = (patch: Partial<typeof DEFAULT_AUTOPILOT_SETTINGS> = {}, answers: ReturnType<typeof answer>[] = []) =>
    ({ profile: createSampleProfile(), answers, settings: { ...DEFAULT_AUTOPILOT_SETTINGS, ...patch } });

  it("fills confident profile facts, leaves filled fields alone", () => {
    const plan = planPage([f("Email", { inputType: "email" }), f("First name", { hasValue: true })], ctx());
    expect(plan.fill.map((i) => [i.fieldId, i.value])).toEqual([["Email", "riley.chen@example.test"]]);
  });
  it("ticks covered declarations with TICK_VALUE and lists uncovered required ones", () => {
    const fields = [box("I certify that the information is true"), box("I agree to the arbitration agreement")];
    const plan = planPage(fields, ctx({ consents: { ...DEFAULT_AUTOPILOT_SETTINGS.consents, truthfulness: true } }));
    expect(plan.fill).toEqual([expect.objectContaining({ fieldId: "I certify that the information is true", value: TICK_VALUE, source: "consent" })]);
    expect(plan.consentsNeeded).toEqual(["I agree to the arbitration agreement"]);
  });
  it("never writes secrets; a required secret is listed as sensitive", () => {
    const plan = planPage([f("Passport number")], ctx());
    expect(plan.fill).toEqual([]);
    expect(plan.sensitiveUnanswered).toEqual(["Passport number"]);
  });
  it("never ticks a plain checkbox", () => {
    const plan = planPage([box("Willing to travel", { required: false })], ctx());
    expect(plan.fill).toEqual([]);
  });
  it("required open questions are candidates for AI help", () => {
    const plan = planPage([f("Describe a project you are proud of", { kind: "textarea", inputType: "textarea" })], ctx());
    expect(plan.requiredUnanswered).toHaveLength(1);
    expect(plan.aiCandidates).toHaveLength(1);
  });
});

describe("settings and history", () => {
  it("normalizeSettings fills defaults and clamps", () => {
    const s = normalizeSettings({ mode: "autopilot", dailyCap: 9999, blockedHosts: ["https://www.LinkedIn.com/jobs", 4], consents: { marketing: true } });
    expect(s.mode).toBe("autopilot");
    expect(s.dailyCap).toBe(200);
    expect(s.blockedHosts).toEqual(["www.linkedin.com"]);
    expect(s.consents).toEqual({ truthfulness: false, dataProcessing: false, demographicProcessing: false, marketing: true });
    expect(normalizeSettings("junk")).toEqual(DEFAULT_AUTOPILOT_SETTINGS);
  });
  it("upsertHistory keeps one entry per run, newest first, capped", () => {
    const run = (id: string) => ({ id, events: [] } as unknown as Parameters<typeof upsertHistory>[1]);
    let list = upsertHistory([], run("a"));
    list = upsertHistory(list, run("b"));
    list = upsertHistory(list, run("a"), 2);
    expect(list.map((r) => r.id)).toEqual(["a", "b"]);
    expect(upsertHistory(list, run("c"), 2).map((r) => r.id)).toEqual(["c", "a"]);
  });
});

describe("grouped tick boxes and frames", () => {
  it("a multi-choice tick-box question takes a saved answer as \"A; B\"", async () => {
    const { planPage: plan } = await import("./plan.ts");
    const field = { id: "langs", label: "Which languages do you speak?", question: "Which languages do you speak?", inputType: "checkbox", kind: "checkbox" as const, required: true, hasValue: false, options: ["English", "French", "German"] };
    const p = plan([field], { profile: createSampleProfile(), answers: [answer("What languages do you speak?", "English; German")], settings: DEFAULT_AUTOPILOT_SETTINGS });
    expect(p.fill).toEqual([expect.objectContaining({ fieldId: "langs", value: "English; German" })]);
    const none = plan([field], { profile: createSampleProfile(), answers: [], settings: DEFAULT_AUTOPILOT_SETTINGS });
    expect(none.fill).toEqual([]);
    expect(none.requiredUnanswered).toEqual(["Which languages do you speak?"]);
  });

  it("pickMomentFrame: captcha anywhere, else the form frame, else a telling moment, else top", async () => {
    const { pickMomentFrame, pickEntriesReply } = await import("./frames.ts");
    const m = (moment: string, inputs = 0) => ({ moment, ats: "generic", confidence: "high", signals: [], counts: { inputs, required: 0, requiredEmpty: 0, buttons: 0 }, errors: [] }) as never;
    expect(pickMomentFrame([{ frameId: 0, moment: m("posting") }, { frameId: 3, moment: m("form", 8) }])?.frameId).toBe(3);
    expect(pickMomentFrame([{ frameId: 0, moment: m("form", 2) }, { frameId: 3, moment: m("form", 8) }])?.frameId).toBe(0);
    expect(pickMomentFrame([{ frameId: 0, moment: m("form", 8) }, { frameId: 5, moment: m("captcha") }])?.frameId).toBe(5);
    expect(pickMomentFrame([{ frameId: 0, moment: m("unknown") }, { frameId: 2, moment: m("unknown"), scannedByParent: true }, { frameId: 4, moment: m("confirmation") }])?.frameId).toBe(4);
    expect(pickMomentFrame([{ frameId: 0, moment: m("unknown") }, { frameId: 2, moment: m("unknown"), scannedByParent: true }])?.frameId).toBe(0);
    expect(pickEntriesReply([{ ok: false, results: [], reason: "This frame is part of its parent page." }, { ok: true, added: 1, results: [{}] }]).added).toBe(1);
    expect(pickEntriesReply([{ ok: false, results: [], reason: "No Education section was found on this page." }]).reason).toMatch(/Education/);
  });
});
