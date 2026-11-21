// v0.9.1: opening the application from a job posting. Only "open the form" labels are pressed; anything that
// could send details (submit, one-click, apply-with-another-site) is never pressed.
import { describe, expect, it } from "vitest";
import { classifyApplyEntry, pickApplyEntry, type ApplyControl } from "./page-nav.ts";

describe("classifyApplyEntry", () => {
  it.each([
    "Apply", "Apply now", "APPLY NOW →", "Apply for this job", "Apply for the position", "Apply to this role", "Easy Apply",
    "Apply on company website", "Start application", "Start your application", "Begin application", "I'm interested", "I’m interested",
    "Apply here", "Apply online", "Continue to application", "Go to application form", "Apply now!", "  apply  ",
  ])("%j opens the application", (label) => expect(classifyApplyEntry(label)).toBe("open"));

  it.each([
    "Submit application", "Apply and submit", "1-Click Apply", "One click apply", "Quick Apply", "Instant apply",
    "Apply with LinkedIn", "Apply with Indeed", "Apply using my profile", "Apply with your saved resume", "Send application",
    "Confirm and apply", "Complete application", "Apply with last application",
  ])("%j is never pressed (risky)", (label) => expect(classifyApplyEntry(label)).toBe("risky"));

  it.each([
    "", "Apply filters", "Applied", "Application status", "How to apply", "Save job", "Share", "Next", "Sign in",
    "Apply now to join our talent community and get updates about future openings at our company",
  ])("%j is not an apply entry", (label) => expect(classifyApplyEntry(label)).toBe("other"));
});

const c = (text: string, extra: Partial<ApplyControl> = {}): ApplyControl => ({ text, submitsForm: false, ...extra });

describe("pickApplyEntry", () => {
  it("picks the first open control", () => {
    expect(pickApplyEntry([c("Save job"), c("Apply now"), c("Apply for this job")])).toEqual({ ok: true, index: 1 });
  });
  it("accepts several Apply links to the same page (top and bottom of a posting)", () => {
    const href = "https://jobs.example.test/req-1/apply";
    expect(pickApplyEntry([c("Apply", { href }), c("Apply for this job", { href: `${href}#form` })])).toEqual({ ok: true, index: 0 });
  });
  it("refuses Apply links that lead to different pages", () => {
    const r = pickApplyEntry([c("Apply", { href: "https://a.example.test/apply" }), c("Apply now", { href: "https://b.example.test/apply" })]);
    expect(r.ok).toBe(false);
  });
  it("never picks a control that submits a form, even if labelled Apply", () => {
    const r = pickApplyEntry([c("Apply", { submitsForm: true })]);
    expect(r).toMatchObject({ ok: false });
  });
  it("skips a form-submitting Apply but uses a separate open control", () => {
    expect(pickApplyEntry([c("Apply", { submitsForm: true }), c("Apply now", { href: "https://jobs.example.test/apply" })])).toEqual({ ok: true, index: 1 });
  });
  it("explains when only risky controls exist", () => {
    const r = pickApplyEntry([c("1-Click Apply"), c("Apply with LinkedIn")]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/1-Click Apply.*yourself/);
  });
  it("explains when nothing applies", () => {
    const r = pickApplyEntry([c("Save job"), c("Share")]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/No Apply button/);
  });
  it("never picks a risky control even next to an open one", () => {
    expect(pickApplyEntry([c("Quick Apply"), c("Apply now")])).toEqual({ ok: true, index: 1 });
  });
});
