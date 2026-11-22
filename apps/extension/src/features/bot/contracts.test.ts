// The submit gate is the single decision point for automatic submission. Every refusal reason is covered.
import { describe, expect, it } from "vitest";
import { DEFAULT_AUTOPILOT_SETTINGS, hostMatches, submitGate, type GateInput } from "./contracts.ts";

const ok: GateInput = {
  settings: { ...DEFAULT_AUTOPILOT_SETTINGS, mode: "autopilot" },
  host: "boards.greenhouse.io",
  moment: { moment: "form", ats: "greenhouse", confidence: "high", signals: [], counts: { inputs: 10, required: 6, requiredEmpty: 0, buttons: 2 }, submitLabel: "Submit application", errors: [] },
  requiredEmpty: 0, sensitiveUnanswered: 0, consentsNeeded: 0, unapprovedAiValues: 0, unverified: 0,
  resumeRequired: true, resumeAttached: true, alreadyApplied: false, submittedToday: 0, msSinceLastSubmit: Infinity,
};
const reason = (patch: Partial<GateInput>) => { const d = submitGate({ ...ok, ...patch }); return d.allow ? "allow" : d.reason; };

describe("submitGate", () => {
  it("allows a clean autopilot page", () => expect(reason({})).toBe("allow"));
  it.each([
    [{ host: "www.linkedin.com" }, "blocked_host"],
    [{ alreadyApplied: true }, "duplicate"],
    [{ moment: { ...ok.moment, moment: "captcha" as const } }, "captcha"],
    [{ moment: { ...ok.moment, moment: "sign_in" as const } }, "sign_in"],
    [{ moment: { ...ok.moment, moment: "create_account" as const } }, "create_account"],
    [{ moment: { ...ok.moment, moment: "verification" as const } }, "verification"],
    [{ moment: { ...ok.moment, moment: "posting" as const } }, "unknown_page"],
    [{ moment: { ...ok.moment, submitLabel: undefined } }, "unknown_page"],
    [{ sensitiveUnanswered: 1 }, "sensitive_unanswered"],
    [{ consentsNeeded: 1 }, "consent_needed"],
    [{ requiredEmpty: 2 }, "required_unanswered"],
    [{ moment: { ...ok.moment, counts: { ...ok.moment.counts, requiredEmpty: 1 } } }, "required_unanswered"],
    [{ unverified: 1 }, "validation_error"],
    [{ moment: { ...ok.moment, errors: ["Email is invalid"] } }, "validation_error"],
    [{ resumeAttached: false }, "upload_failed"],
    [{ unapprovedAiValues: 1 }, "required_unanswered"],
    [{ settings: { ...ok.settings, mode: "assist" as const } }, "assist_mode"],
    [{ settings: { ...ok.settings, submitAllowlist: ["myworkdayjobs.com"] } }, "assist_mode"],
    [{ submittedToday: 25 }, "daily_cap"],
    [{ msSinceLastSubmit: 10_000 }, "too_soon"],
  ] as Array<[Partial<GateInput>, string]>)("%j → %s", (patch, want) => expect(reason(patch)).toBe(want));
  it("AI drafts pass when the user allowed them", () => expect(reason({ unapprovedAiValues: 2, settings: { ...ok.settings, allowAiDrafts: true } })).toBe("allow"));
  it("a review page with a submit control can be submitted", () => expect(reason({ moment: { ...ok.moment, moment: "review" } })).toBe("allow"));
});

describe("hostMatches", () => {
  it("matches the host and its subdomains only", () => {
    expect(hostMatches("www.linkedin.com", ["linkedin.com"])).toBe(true);
    expect(hostMatches("linkedin.com", ["*.linkedin.com"])).toBe(true);
    expect(hostMatches("notlinkedin.com", ["linkedin.com"])).toBe(false);
    expect(hostMatches("acme.wd5.myworkdayjobs.com", ["myworkdayjobs.com"])).toBe(true);
    expect(hostMatches("x.com", ["", "  "])).toBe(false);
  });
});
