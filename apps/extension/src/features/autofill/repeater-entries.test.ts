import { describe, expect, it } from "vitest";
import profile from "../../../e2e/profile.json";
import { mapFields, repeaterEntries, type ScannedField } from "./chrome-api";

describe("repeaterEntries", () => {
  it("builds experience, education and website entries, most recent first", () => {
    const e = repeaterEntries(profile as never);
    expect(e.experience.length).toBeGreaterThan(0);
    expect(e.experience[0].title).toBeTruthy();
    for (const x of e.experience) expect(x.startDate === "" || /^\d{4}(-\d{2})?$/.test(x.startDate!)).toBe(true);
    if (e.experience[0].current === "true") expect(e.experience[0].endDate).toBe("");
    expect(e.education[0]?.school).toBeTruthy();
    expect(e.websites.map((w) => w.url)).toContain("https://jordanavery.example.test");
  });
});

describe("mapFields and guarded questions", () => {
  const field = (over: Partial<ScannedField>): ScannedField => ({ id: "f1", label: "Email", inputType: "email", required: true, hasValue: false, question: "Email", ...over });
  it("never suggests a value for non-normal classes or tick boxes", () => {
    expect(mapFields([field({})], profile as never).candidates).toHaveLength(1);
    expect(mapFields([field({ qclass: "eeo" })], profile as never).candidates).toHaveLength(0);
    expect(mapFields([field({ qclass: "declaration" })], profile as never).candidates).toHaveLength(0);
    expect(mapFields([field({ kind: "checkbox", inputType: "checkbox" })], profile as never).candidates).toHaveLength(0);
  });
});

describe("phone device type", () => {
  it("is not the phone number", () => {
    const f = { id: "d", label: "Phone Device Type", question: "Phone Device Type", inputType: "combobox", kind: "combobox" as const, required: true, hasValue: false, options: ["Home", "Mobile", "Work"] };
    expect(mapFields([f], profile as never).candidates.find((c) => c.fieldId === "d")?.value ?? "").not.toMatch(/555/);
  });
});
