import { describe, expect, it } from "vitest";
import type { ResumeProfile } from "@rezume/contracts";
import { MISSING_PREFIX, mapFields, type ScannedField } from "./chrome-api.ts";

const field = (id: string, label: string, extra: Partial<ScannedField> = {}): ScannedField => ({ id, label, inputType: "text", required: false, hasValue: false, ...extra });
const profile: ResumeProfile = {
  schemaVersion: 1, id: "p", updatedAt: "", contact: { fullName: "", email: "a@example.test", phone: "+1 555 010 3030", links: [] },
  skills: [], experience: [], education: [], certifications: [], projects: [], customSections: [],
};

describe("left-out reasons", () => {
  it("names the profile fact that is missing instead of a generic no-match", () => {
    const result = mapFields([
      field("f1", "First name · first_name"), field("f2", "Email · email", { inputType: "email" }),
      field("f3", "LinkedIn profile · urls[LinkedIn]"), field("f4", "Earliest start date", { inputType: "date" }),
      field("f5", "Gender · gender", { inputType: "select" }),
    ], profile);
    expect(result.candidates.map((c) => c.fieldId)).toEqual(["f2"]);
    const reason = Object.fromEntries(result.skipped.map((s) => [s.fieldId, s.reason]));
    expect(reason.f1).toBe(`${MISSING_PREFIX}first name`);
    expect(reason.f3).toBe(`${MISSING_PREFIX}LinkedIn URL`);
    expect(reason.f4).toBe("No confident match to a profile fact");
    expect(reason.f5).toMatch(/excluded/);
  });
});
