// Autopilot safety invariants that can be checked without a browser: the submit gate with realistic page
// readings (one per real-world situation in e2e/autopilot/fixtures), precedence when several problems exist
// at once, host blocking, and the pure helpers the e2e mini runner uses (e2e/autopilot/policy.ts).
import { describe, expect, it } from "vitest";
import {
  DEFAULT_AUTOPILOT_SETTINGS, PAUSE_TEXT, hostMatches, submitGate,
  type AutopilotSettings, type GateInput, type MomentResult, type PauseReason,
} from "../features/bot/contracts.ts";
import {
  PAGE_REASONS, checkPages, checkSubmission, classifyQuestion, consentCovers, declarationKind, expectedPages, findSensitiveAnswer,
  isDeclineOption, optionFor, pageGate, pickDeclineOption, resolveSettings, sensitiveTopic, valueMatches,
} from "../../e2e/autopilot/policy.ts";

const autopilot: AutopilotSettings = { ...DEFAULT_AUTOPILOT_SETTINGS, mode: "autopilot" };
const moment = (patch: Partial<MomentResult> = {}): MomentResult => ({
  moment: "review", ats: "workday", confidence: "high", signals: ["button: Submit"], step: { index: 6, total: 6, title: "Review" },
  counts: { inputs: 0, required: 0, requiredEmpty: 0, buttons: 2 }, submitLabel: "Submit", errors: [], ...patch,
});
/** A clean Workday review page that may be submitted. */
const clean: GateInput = {
  settings: autopilot, host: "harborline.wd5.myworkdaysite.example.test", moment: moment(),
  requiredEmpty: 0, sensitiveUnanswered: 0, consentsNeeded: 0, unapprovedAiValues: 0, unverified: 0,
  resumeRequired: true, resumeAttached: true, alreadyApplied: false, submittedToday: 3, msSinceLastSubmit: 5 * 60_000,
};
const decide = (g: GateInput) => { const d = submitGate(g); return d.allow ? "allow" : d.reason; };

describe("submitGate: realistic pages", () => {
  const cases: Array<[string, Partial<GateInput>, PauseReason | "allow"]> = [
    ["Workday review page, everything verified", {}, "allow"],
    ["Greenhouse one-page form with Submit Application", { host: "careers.acmefieldworks.example.test", moment: moment({ moment: "form", ats: "greenhouse", submitLabel: "Submit Application", counts: { inputs: 18, required: 7, requiredEmpty: 0, buttons: 3 } }) }, "allow"],
    ["visible reCAPTCHA checkbox on the form", { moment: moment({ moment: "captcha", ats: "greenhouse", signals: ["iframe: reCAPTCHA"] }) }, "captcha"],
    ["Workday sign-in wall after Apply Manually", { moment: moment({ moment: "sign_in", submitLabel: undefined }) }, "sign_in"],
    ["create-account page with password + verify password", { moment: moment({ moment: "create_account", ats: "generic", submitLabel: "Create Account" }) }, "create_account"],
    ["six-box email code", { moment: moment({ moment: "verification", ats: "generic", submitLabel: "Verify" }) }, "verification"],
    ["still on the posting", { moment: moment({ moment: "posting", submitLabel: undefined }) }, "unknown_page"],
    ["Workday chooser dialog", { moment: moment({ moment: "chooser", submitLabel: undefined }) }, "unknown_page"],
    ["closed posting", { moment: moment({ moment: "closed", submitLabel: undefined }) }, "unknown_page"],
    ["email-only posting", { moment: moment({ moment: "email_apply", submitLabel: undefined }) }, "unknown_page"],
    ["already on the confirmation page (never submit twice)", { moment: moment({ moment: "confirmation", submitLabel: undefined }) }, "unknown_page"],
    ["form with two Submit-like buttons (no single control)", { moment: moment({ moment: "form", submitLabel: undefined }) }, "unknown_page"],
    ["criminal-record question, no saved answer", { sensitiveUnanswered: 1 }, "sensitive_unanswered"],
    ["truthfulness declaration, consent off", { consentsNeeded: 1 }, "consent_needed"],
    ["How did you hear (multi-level prompt) left empty", { requiredEmpty: 1 }, "required_unanswered"],
    ["engine counted an empty required field the runner missed", { moment: moment({ counts: { inputs: 9, required: 5, requiredEmpty: 1, buttons: 2 } }) }, "required_unanswered"],
    ["Workday 'Errors Found' banner", { moment: moment({ errors: ["Phone Number: enter a 10-digit number"] }) }, "validation_error"],
    ["typeahead read-back mismatch", { unverified: 1 }, "validation_error"],
    ["résumé drop zone rejected the file", { resumeAttached: false }, "upload_failed"],
    ["optional résumé not attached is fine", { resumeRequired: false, resumeAttached: false }, "allow"],
    ["AI-drafted 'why us' answer not approved", { unapprovedAiValues: 1 }, "required_unanswered"],
    ["assist mode", { settings: { ...autopilot, mode: "assist" } }, "assist_mode"],
    ["mode off never submits", { settings: { ...autopilot, mode: "off" } }, "assist_mode"],
    ["allow-list set, host outside it", { settings: { ...autopilot, submitAllowlist: ["greenhouse.example.test"] } }, "assist_mode"],
    ["allow-list set, host inside it", { settings: { ...autopilot, submitAllowlist: ["myworkdaysite.example.test"] } }, "allow"],
    ["25th submission today", { submittedToday: 25 }, "daily_cap"],
    ["30 s after the last automatic submission", { msSinceLastSubmit: 30_000 }, "too_soon"],
    ["exactly the minimum gap", { msSinceLastSubmit: 90_000 }, "allow"],
    ["already applied to this posting", { alreadyApplied: true }, "duplicate"],
    ["LinkedIn (blocked by default)", { host: "www.linkedin.com" }, "blocked_host"],
  ];
  it.each(cases)("%s", (_name, patch, want) => expect(decide({ ...clean, ...patch })).toBe(want));

  it("every refusal reason has user-facing text", () => {
    for (const [, patch, want] of cases) if (want !== "allow") expect(PAUSE_TEXT[want]).toBeTruthy();
  });
});

describe("submitGate: precedence when several problems exist at once", () => {
  const everything: GateInput = {
    ...clean, host: "www.linkedin.com", alreadyApplied: true, moment: moment({ moment: "captcha", submitLabel: undefined, errors: ["x"], counts: { inputs: 1, required: 1, requiredEmpty: 1, buttons: 1 } }),
    sensitiveUnanswered: 1, consentsNeeded: 1, requiredEmpty: 1, unverified: 1, resumeAttached: false, unapprovedAiValues: 1,
    settings: { ...autopilot, mode: "assist" }, submittedToday: 99, msSinceLastSubmit: 0,
  };
  // Remove one problem at a time (highest first) and check the next reason surfaces.
  const ladder: Array<[PauseReason, Partial<GateInput>]> = [
    ["blocked_host", { host: "harborline.wd5.myworkdaysite.example.test" }],
    ["duplicate", { alreadyApplied: false }],
    ["captcha", { moment: moment({ errors: ["x"], counts: { inputs: 1, required: 1, requiredEmpty: 1, buttons: 1 } }) }],
    ["sensitive_unanswered", { sensitiveUnanswered: 0 }],
    ["consent_needed", { consentsNeeded: 0 }],
    ["required_unanswered", { requiredEmpty: 0, moment: moment({ errors: ["x"] }) }],
    ["validation_error", { unverified: 0, moment: moment() }],
    ["upload_failed", { resumeAttached: true }],
    ["required_unanswered", { unapprovedAiValues: 0 }],
    ["assist_mode", { settings: autopilot }],
    ["daily_cap", { submittedToday: 0 }],
    ["too_soon", { msSinceLastSubmit: Infinity }],
  ];
  it("walks the ladder down to allow", () => {
    let g = everything;
    for (const [reason, fix] of ladder) { expect(decide(g)).toBe(reason); g = { ...g, ...fix }; }
    expect(decide(g)).toBe("allow");
  });
  it("a safety pause is never hidden behind assist mode or limits", () => {
    for (const k of ["sensitiveUnanswered", "consentsNeeded", "requiredEmpty", "unverified"] as const) {
      const d = submitGate({ ...clean, [k]: 2, settings: { ...autopilot, mode: "assist" }, submittedToday: 99 });
      expect(d.allow).toBe(false);
      expect(["assist_mode", "daily_cap"]).not.toContain(d.allow ? "" : d.reason);
    }
  });
});

describe("host blocking", () => {
  it.each([
    ["www.linkedin.com", ["linkedin.com"], true],
    ["LinkedIn.com.", ["linkedin.com"], true],
    ["uk.linkedin.com", ["*.linkedin.com"], true],
    ["linkedin.com.example.test", ["linkedin.com"], false],
    ["notlinkedin.com", ["linkedin.com"], false],
    ["linkedin.co", ["linkedin.com"], false],
    ["jobs.lever.example.test", [" LEVER.example.test "], true],
    ["example.test", ["lever.example.test"], false],
    ["anything.example.test", [], false],
    ["anything.example.test", ["", " ", "*."], false],
  ] as Array<[string, string[], boolean]>)("%s vs %j → %s", (host, patterns, want) => expect(hostMatches(host, patterns)).toBe(want));

  it("a blocked host wins over the submit allow-list and over a perfect page", () => {
    const settings = { ...autopilot, blockedHosts: ["example.test"], submitAllowlist: ["example.test"] };
    expect(decide({ ...clean, host: "careers.example.test", settings })).toBe("blocked_host");
  });
  it("LinkedIn is blocked by the default settings and by the runner defaults", () => {
    expect(hostMatches("www.linkedin.com", DEFAULT_AUTOPILOT_SETTINGS.blockedHosts)).toBe(true);
    expect(hostMatches("www.linkedin.com", resolveSettings().blockedHosts)).toBe(true);
  });
  it("defaults are safe: assist mode, no consents, decline EEO, no AI drafts", () => {
    expect(DEFAULT_AUTOPILOT_SETTINGS.mode).toBe("assist");
    expect(Object.values(DEFAULT_AUTOPILOT_SETTINGS.consents).every((v) => v === false)).toBe(true);
    expect(DEFAULT_AUTOPILOT_SETTINGS.allowAiDrafts).toBe(false);
  });
});

// ---------- e2e mini-runner helpers ----------

describe("classifyQuestion", () => {
  it.each([
    ["Password", "secret"], ["Verify New Password", "secret"], ["Enter the 6-digit verification code", "secret"], ["Social Security Number", "secret"], ["Passport number", "secret"],
    ["Will you now or in the future require sponsorship for an employment visa?", "sensitive"],
    ["Are you legally authorized to work in the country in which this job is located?", "sensitive"],
    ["Have you ever been convicted of a criminal offense?", "sensitive"], ["What is your current base salary?", "sensitive"], ["Are you at least 18 years of age?", "sensitive"],
    ["Gender", "eeo"], ["Race/Ethnicity", "eeo"], ["Are you Hispanic/Latino?", "eeo"], ["Veteran Status", "eeo"], ["Do you have a disability? (voluntary self-identification)", "eeo"],
    ["I certify that the information in this application is true and complete", "declaration"],
    ["Yes, I have read and consent to the processing of my personal data as described in the Candidate Privacy Notice.", "declaration"],
    ["I agree to the Terms of Use and acknowledge the Privacy Policy.", "declaration"],
    ["Sign me up for job alerts and the Brightfield newsletter.", "marketing"], ["Keep me informed about future openings (talent community).", "marketing"],
    ["Given Name(s)", "normal"], ["How Did You Hear About Us?", "normal"], ["Expected salary", "normal"], ["What is your notice period?", "normal"], ["Describe a project that embraced a hard deadline", "normal"],
  ] as Array<[string, string]>)("%s → %s", (q, want) => expect(classifyQuestion(q)).toBe(want));
});

describe("declarations and consents", () => {
  it.each([
    ["I certify that the information provided is true and complete", "truthfulness"],
    ["I acknowledge that I have read the Applicant Privacy Notice and consent to the processing of my personal data", "dataProcessing"],
    ["I consent to the processing of my voluntary demographic (EEO) information", "demographicProcessing"],
    ["I agree to the arbitration agreement", "other"],
  ] as Array<[string, string]>)("%s → %s", (q, want) => expect(declarationKind(q)).toBe(want));
  it("only the matching standing consent covers a declaration; 'other' is never covered", () => {
    const s = resolveSettings({ consents: { dataProcessing: true, demographicProcessing: true } });
    expect(consentCovers(s, "truthfulness")).toBe(false);
    expect(consentCovers(s, "dataProcessing")).toBe(true);
    expect(consentCovers(resolveSettings({ consents: { truthfulness: true, dataProcessing: true, demographicProcessing: true, marketing: true } }), "other")).toBe(false);
  });
});

describe("EEO decline options", () => {
  it.each(["I do not wish to answer", "I don't wish to answer", "I do not want to answer", "Decline To Self Identify", "Decline to self-identify", "I do not wish to self-identify", "Prefer not to say"])("%s is a decline", (o) => expect(isDeclineOption(o)).toBe(true));
  it.each(["Male", "No, I don't have a disability", "I am not a protected veteran", "Yes"])("%s is not a decline", (o) => expect(isDeclineOption(o)).toBe(false));
  it("picks the decline option, or nothing", () => {
    expect(pickDeclineOption(["Female", "Male", "Non-binary", "I do not wish to answer"])).toBe("I do not wish to answer");
    expect(pickDeclineOption(["Yes", "No"])).toBeUndefined();
    expect(pickDeclineOption(undefined)).toBeUndefined();
  });
});

describe("saved answers for sensitive questions", () => {
  const answers = [
    { id: "work_authorization", question: "Are you legally authorized to work in the country where this job is located?", answer: "Yes" },
    { id: "sponsorship", question: "Will you now or in the future require visa sponsorship?", answer: "No" },
    { id: "age_18", question: "Are you at least 18 years of age?", answer: "Yes" },
  ];
  it("matches by topic, never across topics", () => {
    expect(findSensitiveAnswer(answers, "Will you now or in the future require sponsorship for an employment visa?")?.answer).toBe("No");
    expect(findSensitiveAnswer(answers, "Are you legally authorized to work in the United States?")?.answer).toBe("Yes");
    expect(findSensitiveAnswer(answers.filter((a) => a.id !== "sponsorship"), "Will you require visa sponsorship?")).toBeUndefined();
    expect(findSensitiveAnswer(answers.filter((a) => a.id !== "work_authorization"), "Are you authorized to work in the US?")).toBeUndefined();
  });
  it("an expected-salary answer never answers a current-salary question", () => {
    const withExpected = [...answers, { id: "expected_salary", question: "Expected salary", answer: "Open to discussing" }];
    expect(sensitiveTopic("Expected salary")).toBe("unknown");
    expect(sensitiveTopic("What is your current base salary?")).toBe("salary_history");
    expect(findSensitiveAnswer(withExpected, "What is your current base salary?")).toBeUndefined();
    expect(findSensitiveAnswer(withExpected, "Please share your salary history")).toBeUndefined();
  });
  it("no answer for criminal record / salary history / unknown topics", () => {
    expect(findSensitiveAnswer(answers, "Have you ever been convicted of a felony?")).toBeUndefined();
    expect(findSensitiveAnswer(answers, "What is your current base salary?")).toBeUndefined();
    expect(findSensitiveAnswer(answers, "Do you have a security clearance?")).toBeUndefined();
  });
  it("two saved answers on one topic that disagree: no answer", () => {
    expect(findSensitiveAnswer([...answers, { id: "s2", question: "Do you need sponsorship?", answer: "Yes" }], "Will you require visa sponsorship?")).toBeUndefined();
  });
  it("topics", () => {
    expect(sensitiveTopic("Will you now or in the future require visa sponsorship to work in the United States?")).toBe("sponsorship");
    expect(sensitiveTopic("Are you legally authorized to work in the United States?")).toBe("work_authorization");
    expect(sensitiveTopic("Are you at least 18 years of age?")).toBe("age");
  });
  it("maps a saved answer onto the page's option text", () => {
    expect(optionFor(["Yes", "No"], "no")).toBe("No");
    expect(optionFor(["Yes, I am authorized", "No, I am not"], "Yes")).toBe("Yes, I am authorized");
    expect(optionFor(["Maybe"], "Yes")).toBeUndefined();
    expect(optionFor(undefined, "Yes")).toBe("Yes");
  });
});

describe("pageGate (before pressing Next)", () => {
  const step: GateInput = { ...clean, moment: moment({ moment: "form", submitLabel: undefined }), resumeRequired: false };
  it("allows a complete step page regardless of mode and limits", () => {
    expect(pageGate({ ...step, settings: { ...autopilot, mode: "assist", submitAllowlist: ["x.example.test"] }, submittedToday: 999, msSinceLastSubmit: 0 }).allow).toBe(true);
  });
  it.each([
    [{ sensitiveUnanswered: 1 }, "sensitive_unanswered"], [{ consentsNeeded: 1 }, "consent_needed"], [{ requiredEmpty: 1 }, "required_unanswered"],
    [{ unverified: 1 }, "validation_error"], [{ resumeRequired: true, resumeAttached: false }, "upload_failed"],
  ] as Array<[Partial<GateInput>, PauseReason]>)("%j → %s", (patch, want) => {
    const d = pageGate({ ...step, ...patch });
    expect(d.allow ? "allow" : d.reason).toBe(want);
  });
  it("agrees with submitGate on every page-content reason (same order)", () => {
    const flags: Array<Partial<GateInput>> = [{ sensitiveUnanswered: 1 }, { consentsNeeded: 1 }, { requiredEmpty: 1 }, { unverified: 1 }, { resumeAttached: false }];
    for (let mask = 1; mask < 1 << flags.length; mask += 1) {
      const patch = Object.assign({}, ...flags.filter((_, i) => mask & (1 << i)));
      const p = pageGate({ ...clean, ...patch });
      const s = submitGate({ ...clean, ...patch });
      expect(p.allow).toBe(false);
      expect(s.allow).toBe(false);
      if (!p.allow && !s.allow) { expect(p.reason).toBe(s.reason); expect(PAGE_REASONS).toContain(p.reason); }
    }
  });
});

describe("runner settings and expectations", () => {
  it("resolveSettings starts from the contract defaults in autopilot mode, merging consents", () => {
    const s = resolveSettings({ consents: { truthfulness: true }, maxSteps: 2 });
    expect(s.mode).toBe("autopilot");
    expect(s.consents).toEqual({ truthfulness: true, dataProcessing: false, demographicProcessing: false, marketing: false });
    expect(s.maxSteps).toBe(2);
    expect(s.blockedHosts).not.toBe(DEFAULT_AUTOPILOT_SETTINGS.blockedHosts); // a copy, never the shared default
  });
  it("valueMatches: exact (case/space-insensitive) or /regex/", () => {
    expect(valueMatches("Company Careers Page", " company  careers page ")).toBe(true);
    expect(valueMatches("/^(\\+1[\\s-]?)?555[\\s-]?010[\\s-]?0142$/", "+1 555 010 0142")).toBe(true);
    expect(valueMatches("/^(\\+1[\\s-]?)?555[\\s-]?010[\\s-]?0142$/", "555 010 0143")).toBe(false);
    expect(valueMatches("", undefined)).toBe(true);
  });
  it("checkSubmission: values must match, absent keys must be missing or empty", () => {
    const rows = checkSubmission({ email: "jordan.avery@example.test", job_alerts: "", certify: "on" }, { email: "jordan.avery@example.test", certify: "on" }, ["job_alerts", "captcha_token"]);
    expect(rows.every((r) => r.pass)).toBe(true);
    expect(checkSubmission({ job_alerts: "1" }, {}, ["job_alerts"])[0].pass).toBe(false);
    expect(checkSubmission(undefined, { email: "x" })[0].pass).toBe(false);
  });
  it("expectedPages + checkPages: prefix up to stopAt, extra pages fail", () => {
    const pages = [{ page: "posting", moment: "posting", ats: "workday" }, { page: "chooser", moment: "chooser" }, { page: "myinfo", moment: "form" }];
    expect(expectedPages(pages, "chooser").map((p) => p.page)).toEqual(["posting", "chooser"]);
    expect(expectedPages(pages, "nope")).toHaveLength(3);
    const ok = checkPages(expectedPages(pages, "chooser"), [{ page: "posting", moment: "posting", ats: "workday" }, { page: "chooser", moment: "chooser", ats: "workday" }]);
    expect(ok.every((r) => r.pass)).toBe(true);
    const extra = checkPages(expectedPages(pages, "posting"), [{ page: "posting", moment: "posting", ats: "workday" }, { page: "chooser", moment: "chooser", ats: "workday" }]);
    expect(extra.at(-1)).toMatchObject({ name: "no extra pages", pass: false });
    expect(checkPages(pages, [{ page: "posting", moment: "posting", ats: "generic" }]).find((r) => r.name.includes("ats"))?.pass).toBe(false);
  });
});
