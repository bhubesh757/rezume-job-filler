import test from "node:test";
import assert from "node:assert/strict";
import type { ResumeProfile } from "@rezume/contracts";
import { mapFields, type ScannedField } from "./chrome-api.ts";

const profile: ResumeProfile = {
  schemaVersion: 1,
  id: "synthetic-autofill-profile",
  updatedAt: "2026-11-21T00:00:00.000Z",
  contact: { fullName: "Casey Example", email: "casey@example.test", phone: "555-0100", location: "Sample City", links: [{ label: "LinkedIn", url: "https://linkedin.com/in/example" }] },
  skills: [], experience: [], education: [], certifications: [], projects: [], customSections: [],
};

const fields: ScannedField[] = [
  { id: "email", label: "Email address", inputType: "email", required: true, autocomplete: "email", hasValue: false },
  { id: "filled-phone", label: "Phone number", inputType: "tel", required: false, autocomplete: "tel", hasValue: true },
  { id: "dob", label: "Date of birth", inputType: "text", required: true, hasValue: false },
  { id: "linkedin", label: "LinkedIn profile URL", inputType: "url", required: false, hasValue: false },
];

test("maps high-confidence fields, leaves existing values unchecked, and excludes sensitive questions", () => {
  const result = mapFields(fields, profile);
  const email = result.candidates.find((candidate) => candidate.fieldId === "email");
  assert.equal(email?.value, "casey@example.test");
  assert.equal(email?.selected, true);
  assert.equal(email?.confidence, 0.99);
  const filledPhone = result.candidates.find((candidate) => candidate.fieldId === "filled-phone");
  assert.equal(filledPhone?.selected, false);
  assert.match(filledPhone?.reason ?? "", /already contains a value/i);
  assert.equal(result.candidates.some((candidate) => candidate.fieldId === "dob"), false);
  assert.ok(result.skipped.some((entry) => entry.fieldId === "dob" && entry.reason.includes("Sensitive")));
  assert.equal(result.candidates.find((candidate) => candidate.fieldId === "linkedin")?.value, "https://linkedin.com/in/example");
});

test("scan responses stay valid without fileFields and file fields are sanitised", async () => {
  const { isScanResponse, scannedFileFields } = await import("./chrome-api.ts");
  assert.equal(isScanResponse({ ok: true, fields: [] }), true);
  assert.deepEqual(scannedFileFields({ ok: true, fields: [] }), []);
  const parsed = scannedFileFields({ ok: true, fields: [], fileFields: [{ id: "0|rjf-9", label: "Resume/CV", accept: ".pdf", looksLikeResume: true }, { nope: 1 }] });
  assert.deepEqual(parsed, [{ id: "0|rjf-9", label: "Resume/CV", accept: ".pdf", multiple: false, required: false, looksLikeResume: true, currentFiles: [] }]);
});
