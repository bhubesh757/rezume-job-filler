import test from "node:test";
import assert from "node:assert/strict";
import type { ResumeProfile } from "@rezume/contracts";
import { findUnsupportedClaims, scoreResume } from "../../../packages/analysis/src/index.ts";

const profile: ResumeProfile = {
  schemaVersion: 1,
  id: "synthetic-profile",
  updatedAt: "2026-11-21T00:00:00.000Z",
  contact: { fullName: "Jordan Example", email: "jordan@example.test", links: [] },
  headline: "Software engineer",
  summary: { id: "summary-1", sourceType: "user", confidence: "high", text: "Software engineer with Python and SQL experience delivering data tools and internal services. Collaborates with product and engineering groups, documents design decisions, reviews code, and maintains automated quality checks for reliable releases.", sourceFactIds: ["summary-source"] },
  skills: [
    { id: "skill-python", sourceType: "user", confidence: "high", name: "Python" },
    { id: "skill-sql", sourceType: "user", confidence: "high", name: "SQL" },
  ],
  experience: [{ id: "role-1", title: "Engineer", employer: "Example Co", startDate: "2022-01", endDate: "2024-01", bullets: [{ id: "bullet-1", sourceType: "user", confidence: "high", text: "Built Python data tools used by 12 teams.", sourceFactIds: ["bullet-source"] }] }],
  education: [{ id: "education-1", institution: "Example University", degree: "BS", field: "Computer Science" }],
  certifications: [],
  projects: [],
  customSections: [],
};

test("ATS report explains exact evidence and does not promise an employer ATS score", () => {
  const report = scoreResume(profile, "Required: Python and SQL. Experience with Docker is preferred.");
  assert.equal(report.overallScore !== undefined, true);
  assert.deepEqual(report.matchedRequirements.map((item) => item.phrase), ["Python", "SQL"]);
  assert.ok(report.missingRequirements.includes("Docker"));
  assert.equal(report.components.reduce((sum, item) => sum + item.maxScore, 0), 100);
  assert.ok(report.caveats.some((item) => item.includes("not a score from an employer")));
});

test("sparse profiles suppress the overall headline score", () => {
  const sparse = { ...profile, summary: undefined, skills: [], experience: [], education: [], contact: { fullName: "Jordan Example", links: [] } };
  const report = scoreResume(sparse, "");
  assert.equal(report.confidence, "low");
  assert.equal(report.overallScore, undefined);
});

test("factuality check flags new numeric claims", () => {
  assert.equal(findUnsupportedClaims("Built a system serving 100 customers.", ["Built internal systems."]).some((issue) => issue.includes("number/date")), true);
  assert.deepEqual(findUnsupportedClaims("Built Python tools used by 12 teams.", ["Built Python data tools used by 12 teams."]), []);
});
