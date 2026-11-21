import { describe, expect, it } from "vitest";
import type { ResumeProfile } from "@rezume/contracts";
import { buildReviewQueue, confirmFacts, discardFacts } from "./reviewQueue.ts";

const imported = { sourceType: "import" as const, confidence: "medium" as const, sourceLabel: "Imported resume; review before use" };
function importedProfile(): ResumeProfile {
  return {
    schemaVersion: 1, id: "p", updatedAt: "2026-01-01T00:00:00Z",
    contact: { fullName: "Test Person", links: [] },
    summary: { id: "s", text: "Summary text", sourceFactIds: [], ...imported },
    skills: [{ id: "k1", name: "Python", ...imported }, { id: "k2", name: "SQL", sourceType: "user", confidence: "high" }],
    experience: [{ id: "r1", title: "", employer: "", bullets: [{ id: "b1", text: "Did a thing", sourceFactIds: [], ...imported }] },
      { id: "r2", title: "Dev", employer: "Co", startDate: "2024-01", endDate: "2023-01", bullets: [] }],
    education: [{ id: "ed", institution: "Some University, BSc Physics 2020" }],
    certifications: [{ id: "c1", name: "Cert", ...imported }], projects: [], customSections: [],
  };
}

describe("buildReviewQueue", () => {
  it("lists unconfirmed imports, incomplete roles, conflicting dates, and unsplit education", () => {
    const queue = buildReviewQueue(importedProfile());
    expect(queue.map((i) => i.id)).toEqual(["s", "k1", "c1", "r1", "b1", "r2:dates", "ed"]);
    expect(queue.find((i) => i.id === "r1")?.confirmable).toBe(false);
    expect(queue.find((i) => i.id === "k1")?.confirmable).toBe(true);
  });
});

describe("confirmFacts / discardFacts", () => {
  it("confirms without changing text", () => {
    const next = confirmFacts(importedProfile(), new Set(["k1", "b1"]));
    expect(next.skills[0]).toMatchObject({ name: "Python", sourceType: "user", confidence: "high" });
    expect(next.experience[0].bullets[0]).toMatchObject({ text: "Did a thing", sourceType: "user" });
    expect(next.certifications[0].sourceType).toBe("import");
  });

  it("does not upgrade generated text to user-confirmed", () => {
    const p = importedProfile();
    p.summary = { id: "s", text: "Draft", sourceFactIds: ["b1"], sourceType: "generated", confidence: "medium" };
    expect(confirmFacts(p, new Set(["s"])).summary?.sourceType).toBe("generated");
  });

  it("discards only the selected facts and never whole roles", () => {
    const next = discardFacts(importedProfile(), new Set(["k1", "b1", "r1", "s"]));
    expect(next.skills.map((s) => s.id)).toEqual(["k2"]);
    expect(next.summary).toBeUndefined();
    expect(next.experience.map((r) => r.id)).toEqual(["r1", "r2"]);
    expect(next.experience[0].bullets).toEqual([]);
  });
});
