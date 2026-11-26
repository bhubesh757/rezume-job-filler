import { describe, expect, it } from "vitest";
import { applicationsToCsv, applicationStats, markSubmitted, submitManually, upsertApplication, type ApplicationRecord } from "./tracker";

const NOW = new Date("2026-11-26T10:00:00.000Z");
const LATER = new Date("2026-11-26T11:00:00.000Z");
const JOB = { url: "https://jobs.acme.com/sre?src=x", title: "SRE", company: "Acme" };

describe("submitManually (#12 'I sent it myself')", () => {
  it("creates and marks an untracked application as sent by hand", () => {
    const [a] = submitManually([], JOB, NOW);
    expect(a).toMatchObject({ url: JOB.url, title: "SRE", company: "Acme", status: "submitted", submitMethod: "manual", submittedAt: NOW.toISOString(), filledCount: 0 });
  });
  it("marks an in-progress application sent and keeps its fill details", () => {
    const list = upsertApplication([], { ...JOB, filledCount: 9, resumeName: "Acme SRE" }, NOW);
    const [a] = submitManually(list, { ...JOB, url: "https://jobs.acme.com/sre" }, LATER);
    expect(a).toMatchObject({ id: list[0].id, status: "submitted", submitMethod: "manual", filledCount: 9, resumeName: "Acme SRE", submittedAt: LATER.toISOString() });
  });
  it("keeps an application the site already confirmed as it was", () => {
    const list = markSubmitted(upsertApplication([], JOB, NOW), JOB.url, NOW);
    const after = submitManually(list, JOB, LATER);
    expect(after[0].submitMethod).toBe("site");
    expect(after[0].submittedAt).toBe(NOW.toISOString());
  });
  it("does not touch other applications", () => {
    const other: ApplicationRecord = upsertApplication([], { url: "https://b.com/2", title: "B", company: "B" }, NOW)[0];
    const after = submitManually([other], JOB, LATER);
    expect(after).toHaveLength(2);
    expect(after.find((a) => a.id === other.id)).toEqual(other);
  });
  it("ignores a missing url", () => {
    const list: ApplicationRecord[] = [];
    expect(submitManually(list, { url: "", title: "x", company: "y" }, NOW)).toBe(list);
  });
  it("counts as sent in the stats", () => {
    expect(applicationStats(submitManually([], JOB, NOW))).toMatchObject({ total: 1, sent: 1, inProgress: 0, awaiting: 1 });
  });
  it("shows as Sent in the CSV", () => {
    expect(applicationsToCsv(submitManually([], JOB, NOW))).toContain(",Sent,");
  });
});

describe("markSubmitted method", () => {
  it("defaults to the site confirming it", () => {
    expect(markSubmitted(upsertApplication([], JOB, NOW), JOB.url, LATER)[0].submitMethod).toBe("site");
  });
  it("records Autopilot", () => {
    expect(markSubmitted(upsertApplication([], JOB, NOW), JOB.url, LATER, "autopilot")[0].submitMethod).toBe("autopilot");
  });
});
