// Regression table for the scan-time option matcher (chrome-api.ts matchOption), acceptance area 2.
import { describe, expect, it } from "vitest";
import { matchOption } from "./chrome-api.ts";

describe("matchOption: exact, case and whitespace", () => {
  it.each([
    ["Canada", ["Mexico", "Canada"], "Canada"],
    ["canada", ["Mexico", "Canada"], "Canada"],
    ["  Mexico  ", ["Chile", "Mexico"], "Mexico"],
    ["Bachelor’s Degree", ["Bachelor's Degree", "Master's Degree"], "Bachelor's Degree"],
    ["New  Zealand", ["Australia", "New Zealand"], "New Zealand"],
    ["Prefer not to say", ["Yes", "Prefer not to say"], "Prefer not to say"],
  ])("%j picks %j from %j", (value, options, expected) => {
    expect(matchOption(options, value)).toBe(expected);
  });

  it.each([
    [undefined, "Canada"],
    [[], "Canada"],
    [["Canada"], "   "],
    [["Canada"], ""],
  ])("no options or no value gives nothing (%j, %j)", (options, value) => {
    expect(matchOption(options as string[] | undefined, value as string)).toBeUndefined();
  });
});

describe("matchOption: equivalences by fact", () => {
  it.each([
    ["USA", "country", ["Canada", "United States of America"], "United States of America"],
    ["UK", "country", ["France", "United Kingdom"], "United Kingdom"],
    ["Great Britain", "country", ["France", "United Kingdom"], "United Kingdom"],
    ["Deutschland", "country", ["Austria", "Germany"], "Germany"],
    ["UAE", "country", ["Oman", "United Arab Emirates"], "United Arab Emirates"],
    ["Holland", "country", ["Belgium", "Netherlands"], "Netherlands"],
    ["CA", "region", ["California", "Colorado"], "California"],
    ["Texas", "region", ["TX", "Tennessee"], "TX"],
    ["New York", "region", ["NY", "NJ"], "NY"],
    ["Bachelor of Science", "degree", ["Associate's Degree", "Bachelor's Degree"], "Bachelor's Degree"],
    ["MBA", "degree", ["Bachelor's", "MBA"], "MBA"],
    ["PhD", "degree", ["Master's Degree", "Doctorate (PhD)"], "Doctorate (PhD)"],
    ["7", "yearsExperience", ["0-1", "2-4", "5-7", "8+"], "5-7"],
    ["10", "yearsExperience", ["0-1", "2-4", "5-7", "8+"], "8+"],
    ["0", "yearsExperience", ["Less than 1 year", "1-3 years"], "Less than 1 year"],
  ])("%j (%s) is the same as %j", (value, key, options, expected) => {
    expect(matchOption(options, value, key)).toBe(expected);
  });

  it.each([
    ["Yes", ["No", "Yes, I can"], "Yes, I can"],
    ["No, thanks", ["Yes", "No"], "No"],
    ["Yes", ["Yes, full time"], "Yes, full time"],
  ])("yes/no %j picks %j from %j", (value, options, expected) => {
    expect(matchOption(options, value)).toBe(expected);
  });

  it("an unambiguous prefix or contained label is accepted", () => {
    expect(matchOption(["Texas (TX)", "Ohio"], "Texas")).toBe("Texas (TX)");
    expect(matchOption(["Hybrid - two days a week", "Remote"], "Hybrid")).toBe("Hybrid - two days a week");
  });
});

describe("matchOption: similar but different meaning must not match", () => {
  it.each([
    ["Bachelor's", ["Master's Degree"]],
    ["Master's", ["Bachelor's Degree", "Associate's Degree"]],
    ["Remote", ["Hybrid", "On-site"]],
    ["Hybrid", ["Remote", "Onsite"]],
    ["Senior", ["Junior", "Principal"]],
    ["Junior", ["Senior Engineer"]],
    ["Austria", ["Australia", "Germany"]],
    ["Full-time", ["Part-time"]],
    ["Male", ["Prefer not to say"]],
    ["Yes", ["Nope"]],
  ])("%j is not chosen from %j", (value, options) => {
    expect(matchOption(options, value)).toBeUndefined();
  });

  it("a shared partial word in two labels is refused rather than guessed", () => {
    expect(matchOption(["Bachelor of Arts", "Bachelor of Science"], "Bachelor")).toBeUndefined();
  });

  it("degree levels with two choices of the same level are not guessed", () => {
    expect(matchOption(["Bachelor of Arts", "Bachelor of Engineering"], "Bachelor of Science", "degree")).toBeUndefined();
  });
});

describe("matchOption: known defects (expected to fail until fixed)", () => {
  it("fixed (was a defect): 'Virginia' is not West Virginia", () => {
    // Repro: matchOption(["West Virginia", "Oregon"], "Virginia", "region") returns "West Virginia".
    expect(matchOption(["West Virginia", "Oregon"], "Virginia", "region")).toBeUndefined();
  });

  it("fixed (was a defect): 'Niger' is not Nigeria", () => {
    // Repro: matchOption(["Nigeria", "Chad"], "Niger", "country") returns "Nigeria" (prefix match).
    expect(matchOption(["Nigeria", "Chad"], "Niger", "country")).toBeUndefined();
  });

  it("fixed (was a defect): an ambiguous 'Yes' is not silently resolved to the first of two Yes options", () => {
    // Repro: matchOption(["Yes, full time", "Yes, part time"], "Yes") returns "Yes, full time".
    // The fill-time matcher (pickOption) reports both as ambiguous, so the two matchers disagree.
    expect(matchOption(["Yes, full time", "Yes, part time"], "Yes")).toBeUndefined();
  });
});
