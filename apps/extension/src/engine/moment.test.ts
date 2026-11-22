import { describe, expect, it } from "vitest";
import { classifyMoment, parseStep, type PageFeatures } from "./moment";
import { detectAts } from "./ats";
import { judgeSubmit, type PageSnapshot } from "./judge";

const base: PageFeatures = {
  url: "https://jobs.example.test/apply", title: "Apply", headings: [], text: "", inputs: 0, textInputs: 0, passwordInputs: 0,
  confirmPassword: false, otpInputs: 0, captcha: false, buttons: [], applyEntries: [], submitLabels: [], nextLabels: [], mailtoLinks: 0, fileInputs: 0,
};
const m = (over: Partial<PageFeatures>) => classifyMoment({ ...base, ...over }).moment;

describe("classifyMoment", () => {
  it("captcha first", () => expect(m({ captcha: true, inputs: 5, submitLabels: ["Submit"] })).toBe("captcha"));
  it("sign in vs create account", () => {
    expect(m({ inputs: 1, textInputs: 1, passwordInputs: 1, buttons: ["Sign In", "Create Account"], headings: ["Sign In"] })).toBe("sign_in");
    expect(m({ inputs: 2, textInputs: 1, passwordInputs: 2, confirmPassword: true, buttons: ["Create Account"], headings: ["Create Account"] })).toBe("create_account");
  });
  it("verification code step", () => expect(m({ inputs: 0, otpInputs: 6, text: "Enter the code we sent to your email" })).toBe("verification"));
  it("chooser", () => expect(m({ buttons: ["Autofill with Resume", "Apply Manually", "Use My Last Application"] })).toBe("chooser"));
  it("form and review", () => {
    expect(m({ inputs: 6, textInputs: 4, nextLabels: ["Save and Continue"] })).toBe("form");
    expect(m({ inputs: 0, submitLabels: ["Submit"], headings: ["Review"] })).toBe("review");
  });
  it("confirmation", () => {
    expect(m({ text: "Thank you for applying! We have received your application." })).toBe("confirmation");
    expect(m({ url: "https://x.test/apply/thank-you", text: "All done" })).toBe("confirmation");
    expect(m({ headings: ["Thank you!"], text: "Your application for Clinical Data Engineer has been received." })).toBe("confirmation");
  });
  it("posting, closed and email apply", () => {
    expect(m({ applyEntries: ["Apply now"], text: "Thank you for your interest in Acme. Responsibilities…" })).toBe("posting");
    expect(m({ text: "This job is no longer accepting applications." })).toBe("closed");
    expect(m({ text: "To apply, send your CV to jobs@acme.test", mailtoLinks: 1 })).toBe("email_apply");
    expect(m({})).toBe("unknown");
  });
  it("parses wizard steps", () => {
    expect(parseStep("Step 2 of 5 My Information")).toEqual({ index: 2, total: 5 });
    expect(parseStep("current step 3 of 6", ["My Experience"])).toEqual({ index: 3, total: 6, title: "My Experience" });
    expect(parseStep("We have 3 of 5 offices")).toBeUndefined();
  });
});

describe("detectAts", () => {
  it("by host, marker and embed", () => {
    expect(detectAts({ host: "acme.wd5.myworkdayjobs.com" }).ats).toBe("workday");
    expect(detectAts({ host: "job-boards.greenhouse.io" }).ats).toBe("greenhouse");
    expect(detectAts({ host: "jobs.lever.co" }).ats).toBe("lever");
    expect(detectAts({ host: "careers.acme.test", embedHosts: ["boards.greenhouse.io"] }).ats).toBe("greenhouse");
    expect(detectAts({ host: "careers.acme.test", markers: ["workday"] }).ats).toBe("workday");
    expect(detectAts({ host: "careers.acme.test", path: "/jobs?gh_jid=123" }).ats).toBe("greenhouse");
    expect(detectAts({ host: "careers.acme.test" }).ats).toBe("generic");
  });
});

describe("judgeSubmit", () => {
  const snap = (over: Partial<PageSnapshot>): PageSnapshot => ({ url: "https://x.test/apply", text: "Apply", headings: [], errors: [], captcha: false, fieldKeys: ["a", "b", "c"], ...over });
  const before = snap({});
  it("confirmed", () => expect(judgeSubmit(before, snap({ text: "Thank you for applying", fieldKeys: [] }), 500)?.outcome).toBe("confirmed"));
  it("validation error", () => expect(judgeSubmit(before, snap({ errors: ["Email is required"] }), 500)?.outcome).toBe("validation_error"));
  it("captcha", () => expect(judgeSubmit(before, snap({ captcha: true }), 500)?.outcome).toBe("captcha"));
  it("step advanced", () => expect(judgeSubmit(before, snap({ fieldKeys: ["d", "e"] }), 500)?.outcome).toBe("step_advanced"));
  it("keeps watching, then no change", () => {
    expect(judgeSubmit(before, snap({}), 500)).toBeUndefined();
    expect(judgeSubmit(before, snap({}), 15000, true)?.outcome).toBe("no_change");
    expect(judgeSubmit(before, snap({ url: "https://x.test/other", fieldKeys: [] }), 15000, true)?.outcome).toBe("navigated_unconfirmed");
  });
});
