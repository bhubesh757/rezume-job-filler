import { describe, it, expect, vi } from "vitest";

vi.mock("pdfjs-dist", () => ({ getDocument: vi.fn(), GlobalWorkerOptions: {} }));
vi.mock("pdfjs-dist/build/pdf.worker.min.mjs?url", () => ({ default: "worker.js" }));
vi.mock("mammoth", () => ({ extractRawText: vi.fn() }));

import { groupExperience, parseRoleHeader, profileDraftFromText } from "./importer";

describe("parseRoleHeader", () => {
  it("parses year ranges with title and employer", () => {
    expect(parseRoleHeader("Support Lead — Harbor Labs 2021 – 2023")).toMatchObject({ title: "Support Lead", employer: "Harbor Labs", startDate: "2021", endDate: "2023" });
  });
  it("parses month names and Present", () => {
    const h = parseRoleHeader("Analyst, Fern Co. | Jan 2020 - Present");
    expect(h).toMatchObject({ title: "Analyst", employer: "Fern Co.", startDate: "2020-01", current: true });
    expect(h?.endDate).toBeUndefined();
  });
  it("parses ISO months with 'to'", () => {
    expect(parseRoleHeader("Designer at Pixel Mill 2019-03 to 2022-07")).toMatchObject({ title: "Designer", employer: "Pixel Mill", startDate: "2019-03", endDate: "2022-07" });
  });
  it("accepts undated Title at Employer but not bullets or sentences", () => {
    expect(parseRoleHeader("Barista at Corner Cafe")).toMatchObject({ title: "Barista", employer: "Corner Cafe" });
    expect(parseRoleHeader("- Worked at the front desk")).toBeUndefined();
    expect(parseRoleHeader("Reduced wait time at checkout by a third.")).toBeUndefined();
    expect(parseRoleHeader("Improved onboarding, cutting churn")).toBeUndefined();
  });
});

describe("groupExperience", () => {
  it("groups bullets under each role and keeps import provenance", () => {
    const roles = groupExperience([
      "Support Lead — Harbor Labs 2021 – 2023", "• Answered tickets", "- Wrote help articles", "* Trained new staff",
      "Analyst, Fern Co. | Jan 2020 - Present", "• Built weekly reports",
    ]);
    expect(roles).toHaveLength(2);
    expect(roles[0].bullets.map((b) => b.text)).toEqual(["Answered tickets", "Wrote help articles", "Trained new staff"]);
    expect(roles[1]).toMatchObject({ title: "Analyst", employer: "Fern Co.", startDate: "2020-01", current: true });
    expect(roles.flatMap((r) => r.bullets).every((b) => b.sourceType === "import")).toBe(true);
  });
  it("keeps a role without dates and leaves fields empty", () => {
    const roles = groupExperience(["Barista at Corner Cafe", "• Made drinks"]);
    expect(roles).toHaveLength(1);
    expect(roles[0].startDate).toBeUndefined();
    expect(roles[0].bullets).toHaveLength(1);
  });
  it("puts leading bullets with no header in an empty role", () => {
    const roles = groupExperience(["• Did something useful"]);
    expect(roles[0]).toMatchObject({ title: "", employer: "" });
  });
  it("attaches a date-only line to the preceding undated header", () => {
    const roles = groupExperience(["Tutor at Bright Minds", "Sep 2018 - Jun 2019", "- Taught algebra"]);
    expect(roles).toHaveLength(1);
    expect(roles[0]).toMatchObject({ startDate: "2018-09", endDate: "2019-06" });
  });
});

describe("profileDraftFromText", () => {
  it("builds grouped roles from a synthetic resume", () => {
    const text = ["Sam Example", "sam@example.test", "EXPERIENCE", "Support Lead — Harbor Labs 2021 – 2023", "• Answered tickets", "Skills", "Writing, Triage"].join("\n");
    const profile = profileDraftFromText(text);
    expect(profile.experience).toHaveLength(1);
    expect(profile.experience[0].bullets[0].text).toBe("Answered tickets");
    expect(profile.skills.map((s) => s.name)).toEqual(["Writing", "Triage"]);
  });
});
