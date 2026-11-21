import { describe, expect, it } from "vitest";
import type { ResumeProfile } from "@rezume/contracts";
import { runPreExportCheck } from "./preExportCheck.ts";

function profile(overrides: Partial<ResumeProfile> = {}): ResumeProfile {
  return {
    schemaVersion: 1, id: "p", updatedAt: "2026-01-01T00:00:00Z",
    contact: { fullName: "Test Person", email: "test@example.test", links: [] },
    headline: "Engineer",
    summary: { id: "s", text: "Builds things.", sourceType: "user", confidence: "high", sourceFactIds: [] },
    skills: [{ id: "k", name: "TypeScript", sourceType: "user", confidence: "high" }],
    experience: [{ id: "e1", title: "Engineer", employer: "Example Co", startDate: "2022-01", endDate: "2024-06", bullets: [{ id: "b1", text: "Built a tool.", sourceType: "user", confidence: "high", sourceFactIds: [] }] }],
    education: [{ id: "ed", institution: "Example University", degree: "B.S." }],
    certifications: [], projects: [], customSections: [],
    ...overrides,
  };
}
const ids = (p: ResumeProfile, order?: Parameters<typeof runPreExportCheck>[1]) => runPreExportCheck(p, order).issues.map((i) => i.id);

describe("runPreExportCheck", () => {
  it("passes a complete profile when empty sections are left out of the order", () => {
    const result = runPreExportCheck(profile(), { sectionOrder: ["summary", "experience", "education", "skills"] });
    expect(result.ready).toBe(true);
    expect(result.issues).toEqual([]);
    expect(result.estimatedPages).toBe(1);
  });

  it("blocks export without a name or contact method", () => {
    const result = runPreExportCheck(profile({ contact: { fullName: " ", links: [] } }));
    expect(result.ready).toBe(false);
    expect(result.issues.slice(0, 2).map((i) => i.id)).toEqual(["contact-name", "contact-method"]);
  });

  it("flags reversed, malformed, and missing dates", () => {
    const base = profile().experience[0];
    expect(ids(profile({ experience: [{ ...base, startDate: "2024-05", endDate: "2023-01" }] }))).toContain("date-order-e1");
    expect(ids(profile({ experience: [{ ...base, startDate: "Jan 2022" }] }))).toContain("date-start-format-e1");
    expect(ids(profile({ experience: [{ ...base, endDate: undefined }] }))).toContain("date-end-missing-e1");
    expect(ids(profile({ experience: [{ ...base, endDate: undefined, current: true }] }))).not.toContain("date-end-missing-e1");
    expect(ids(profile({ experience: [{ ...base, endDate: "2024" }] }))).toContain("date-mixed-precision");
  });

  it("reports empty sections that are still in the export order", () => {
    expect(ids(profile())).toContain("section-empty-projects");
  });

  it("blocks generated text with no source facts and warns on unconfirmed imports", () => {
    const result = runPreExportCheck(profile({
      summary: { id: "g", text: "Invented.", sourceType: "generated", confidence: "medium", sourceFactIds: [] },
      skills: [{ id: "k2", name: "Go", sourceType: "import", confidence: "medium" }],
    }));
    expect(result.ready).toBe(false);
    expect(result.issues.map((i) => i.id)).toEqual(expect.arrayContaining(["provenance-g", "provenance-unconfirmed-import"]));
  });

  it("warns on small fonts and long resumes", () => {
    expect(ids(profile(), { fontSizes: { body: 8, contact: 7, heading: 9 } })).toEqual(expect.arrayContaining(["font-body", "font-small"]));
    const long = Array.from({ length: 12 }, (_, i) => ({ ...profile().experience[0], id: `e${i}`, bullets: Array.from({ length: 6 }, (_, j) => ({ id: `b${i}-${j}`, text: "x".repeat(180), sourceType: "user" as const, confidence: "high" as const, sourceFactIds: [] })) }));
    const result = runPreExportCheck(profile({ experience: long }));
    expect(result.estimatedPages).toBeGreaterThan(2);
    expect(result.issues.map((i) => i.id)).toContain("length-pages");
  });
});
