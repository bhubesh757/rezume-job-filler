// v0.9: outcomes after applying, private notes, fields left for you, stats and CSV export.
import { describe, expect, it } from "vitest";
import { applicationStats, applicationsToCsv, csvCell, markSubmitted, NOTES_MAX, setNotes, setOutcome, upsertApplication, type ApplicationRecord } from "./tracker.ts";

const at = (m: number) => new Date(Date.UTC(2026, 10, 22, 9, m, 0));
const job = (n: number) => ({ url: `https://jobs.example.test/req-${n}`, title: `Role ${n}`, company: "Example Co" });

function sample(): ApplicationRecord[] {
  let list: ApplicationRecord[] = [];
  list = upsertApplication(list, { ...job(1), filledCount: 9, leftForYou: 2 }, at(0));
  list = upsertApplication(list, { ...job(2), filledCount: 4 }, at(1));
  list = upsertApplication(list, { ...job(3), filledCount: 7 }, at(2));
  list = markSubmitted(list, job(1).url, at(3));
  list = markSubmitted(list, job(3).url, at(4));
  return list;
}
const byUrl = (list: ApplicationRecord[], n: number) => list.find((a) => a.url === job(n).url)!;

describe("leftForYou", () => {
  it("is stored on create and replaced by the latest fill", () => {
    let list = upsertApplication([], { ...job(1), filledCount: 5, leftForYou: 3 }, at(0));
    expect(list[0].leftForYou).toBe(3);
    list = upsertApplication(list, { ...job(1), filledCount: 6, leftForYou: 0 }, at(1));
    expect(list[0].leftForYou).toBe(0);
    list = upsertApplication(list, { ...job(1) }, at(2));
    expect(list[0].leftForYou).toBe(0);
  });
});

describe("setOutcome", () => {
  it("records an outcome with a timestamp on a sent application", () => {
    const start = sample();
    const list = setOutcome(start, byUrl(start, 1).id, "interviewing", at(10));
    const a = byUrl(list, 1);
    expect(a.outcome).toBe("interviewing");
    expect(a.outcomeAt).toBe(at(10).toISOString());
    expect(a.updatedAt).toBe(at(10).toISOString());
  });
  it("refuses an outcome for an application that is still in progress", () => {
    const list = sample();
    expect(setOutcome(list, byUrl(list, 2).id, "offer", at(10))).toEqual(list);
  });
  it("clears the outcome with undefined", () => {
    let list = sample();
    list = setOutcome(list, byUrl(list, 1).id, "offer", at(10));
    list = setOutcome(list, byUrl(list, 1).id, undefined, at(11));
    expect(byUrl(list, 1)).not.toHaveProperty("outcome");
    expect(byUrl(list, 1)).not.toHaveProperty("outcomeAt");
  });
  it("ignores unknown outcome values (e.g. from tampered storage)", () => {
    const list = sample();
    expect(setOutcome(list, byUrl(list, 1).id, "hired" as never, at(10))).toBe(list);
  });
  it("leaves other applications untouched", () => {
    const list = sample();
    const next = setOutcome(list, byUrl(list, 1).id, "rejected", at(10));
    expect(byUrl(next, 3)).toBe(byUrl(list, 3));
  });
});

describe("setNotes", () => {
  it("stores trimmed-at-end notes, capped at NOTES_MAX", () => {
    const list = sample();
    const next = setNotes(list, byUrl(list, 2).id, `${"x".repeat(NOTES_MAX + 50)}`, at(5));
    expect(byUrl(next, 2).notes).toHaveLength(NOTES_MAX);
    expect(setNotes(list, byUrl(list, 2).id, "Call Sam Friday  \n", at(5)).find((a) => a.url === job(2).url)!.notes).toBe("Call Sam Friday");
  });
  it("removes the notes when emptied", () => {
    const start = sample();
    let list = setNotes(start, byUrl(start, 2).id, "hello", at(5));
    list = setNotes(list, byUrl(list, 2).id, "   ", at(6));
    expect(byUrl(list, 2)).not.toHaveProperty("notes");
  });
});

describe("applicationStats", () => {
  it("counts the pipeline; no_response is not 'heard back'", () => {
    let list = sample();
    expect(applicationStats(list)).toEqual({ total: 3, inProgress: 1, sent: 2, awaiting: 2, heardBack: 0, interviewing: 0, offers: 0, rejected: 0 });
    list = setOutcome(list, byUrl(list, 1).id, "interviewing", at(10));
    list = setOutcome(list, byUrl(list, 3).id, "no_response", at(10));
    expect(applicationStats(list)).toMatchObject({ awaiting: 0, heardBack: 1, interviewing: 1 });
    expect(applicationStats([])).toMatchObject({ total: 0, sent: 0 });
  });
});

describe("CSV export", () => {
  it.each([
    ["plain", "plain"],
    ["a,b", '"a,b"'],
    ['say "hi"', '"say ""hi"""'],
    ["line\nbreak", '"line\nbreak"'],
    ["=HYPERLINK(\"x\")", '"\'=HYPERLINK(""x"")"'],
    ["+1 555", "'+1 555"],
    ["-2", "'-2"],
    ["@SUM(A1)", "'@SUM(A1)"],
    [undefined, ""],
    [7, "7"],
  ])("csvCell(%j) -> %j", (input, out) => {
    expect(csvCell(input)).toBe(out);
  });

  it("has a header and one row per application with readable labels", () => {
    let list = sample();
    list = setOutcome(list, byUrl(list, 1).id, "offer", at(10));
    list = setNotes(list, byUrl(list, 1).id, "Start date, salary", at(10));
    const lines = applicationsToCsv(list).trimEnd().split("\r\n");
    expect(lines).toHaveLength(4);
    expect(lines[0]).toBe("Role,Company,Link,Status,Outcome,Started,Sent,Fields filled,Left for you,Résumé,Notes");
    const row1 = lines.find((l) => l.startsWith("Role 1,"))!;
    expect(row1).toBe('Role 1,Example Co,https://jobs.example.test/req-1,Sent,Offer,2026-11-22,2026-11-22,9,2,,"Start date, salary"');
    expect(lines.find((l) => l.startsWith("Role 2,"))).toContain(",In progress,,");
  });
});
