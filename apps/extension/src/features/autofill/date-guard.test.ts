import { describe, expect, it } from "vitest";
import { expectsDate, looksLikeDate, mapFields, type ScannedField } from "./chrome-api";
import type { ResumeProfile } from "@rezume/contracts";

const field = (over: Partial<ScannedField>): ScannedField => ({ id: "f1", tagName: "input", inputType: "text", hasValue: false, question: "When can you start a new role?", label: "When can you start a new role?", ...over } as ScannedField);
import testProfile from "../../../e2e/profile.json";
const profile = testProfile as unknown as ResumeProfile;
const answers = [{ id: "a1", question: "When can you start?", answer: "30 days", updatedAt: "2026-11-01T00:00:00.000Z" }];

describe("date pickers never get free-text saved answers (real Ashby form)", () => {
  it.each(["Pick date...", "Select date", "dd/mm/yyyy", "MM/DD/YYYY", "mm / yy", "Choose a date"])("placeholder %s expects a date", (placeholder) => {
    expect(expectsDate({ inputType: "text", placeholder })).toBe(true);
  });
  it.each(["Type here...", "Start typing...", "e.g. 30 days", ""])("placeholder %s does not", (placeholder) => {
    expect(expectsDate({ inputType: "text", placeholder })).toBe(false);
  });
  it.each(["date", "month", "datetime-local"])("input type %s expects a date", (inputType) => expect(expectsDate({ inputType })).toBe(true));
  it("segmented date expects a date", () => expect(expectsDate({ inputType: "text", dateFormat: "MM/YYYY" })).toBe(true));
  it.each(["2027-01-15", "2027-01", "15/01/2027", "1-2-27", "01/2027", "Jan 15, 2027", "15 January 2027", "Sept 3rd 2027"])("%s is a date", (v) => expect(looksLikeDate(v)).toBe(true));
  it.each(["30 days", "Immediately", "2 weeks", "Next month", "1 month notice", "2027", ""])("%s is not a date", (v) => expect(looksLikeDate(v)).toBe(false));
  it("skips the saved notice period on a 'Pick date…' field and says why", () => {
    const r = mapFields([field({ placeholder: "Pick date..." })], profile, answers);
    expect(r.candidates).toHaveLength(0);
    expect(r.skipped[0].reason).toMatch(/wants a date/);
  });
  it("still fills the same saved answer into a plain text field", () => {
    const r = mapFields([field({ placeholder: "Type here..." })], profile, answers);
    expect(r.candidates[0]?.value).toBe("30 days");
  });
  it("fills a saved date into a date picker", () => {
    const r = mapFields([field({ placeholder: "Pick date..." })], profile, [{ ...answers[0], answer: "2027-01-15" }]);
    expect(r.candidates[0]?.value).toBe("2027-01-15");
  });
});
