import { describe, expect, it } from "vitest";
import type { ApplicationRecord } from "../application/tracker";
import {
  answerRecap, appliedToday, appliedTodayText, completionStats, decodeBase64, plural, resumeDownload, sameLocalDay, savedAnswerQuestion, shouldCelebrate, stillOpen,
} from "./completion";

const NOW = new Date(2026, 10, 26, 15, 0, 0); // local time
const app = (id: string, extra: Partial<ApplicationRecord> = {}): ApplicationRecord => ({
  id, url: `https://jobs.example.com/${id}`, title: `Role ${id}`, company: "Co", status: "in_progress",
  startedAt: "2026-11-20T10:00:00.000Z", updatedAt: "2026-11-20T10:00:00.000Z", filledCount: 3, ...extra,
});
const sentAt = (d: Date) => ({ status: "submitted" as const, submittedAt: d.toISOString() });

describe("appliedToday", () => {
  it("counts only applications sent today (local)", () => {
    const list = [
      app("a", sentAt(new Date(2026, 10, 26, 9))), app("b", sentAt(new Date(2026, 10, 26, 23, 59))),
      app("c", sentAt(new Date(2026, 10, 25, 23, 59))), app("d"), app("e", { status: "submitted" }),
    ];
    expect(appliedToday(list, NOW)).toBe(2);
  });
  it("ignores bad dates", () => { expect(appliedToday([app("a", { status: "submitted", submittedAt: "nope" })], NOW)).toBe(0); });
  it("is 0 for an empty list", () => { expect(appliedToday([], NOW)).toBe(0); });
  it("text", () => { expect(appliedTodayText(1)).toBe("1 applied today"); expect(appliedTodayText(4)).toBe("4 applied today"); });
  it("sameLocalDay", () => {
    expect(sameLocalDay(new Date(2026, 0, 1, 0, 1), new Date(2026, 0, 1, 23, 59))).toBe(true);
    expect(sameLocalDay(new Date(2026, 0, 1), new Date(2025, 0, 1))).toBe(false);
  });
});

describe("stillOpen", () => {
  const list = [
    app("old", { updatedAt: "2026-11-01T00:00:00.000Z" }), app("new", { updatedAt: "2026-11-25T00:00:00.000Z" }),
    app("sent", { status: "submitted", updatedAt: "2026-11-26T00:00:00.000Z" }), app("mid", { updatedAt: "2026-11-10T00:00:00.000Z" }),
  ];
  it("lists in-progress applications, newest first", () => { expect(stillOpen(list).map((a) => a.id)).toEqual(["new", "mid", "old"]); });
  it("leaves out the current one, ignoring query strings", () => { expect(stillOpen(list, "https://jobs.example.com/new?utm=1").map((a) => a.id)).toEqual(["mid", "old"]); });
  it("caps the list", () => { expect(stillOpen(list, "", 1).map((a) => a.id)).toEqual(["new"]); expect(stillOpen(list, "", -1)).toEqual([]); });
  it("does not reorder the input", () => { stillOpen(list); expect(list[0].id).toBe("old"); });
});

describe("answer recap", () => {
  it("parses the saved-answer question from the reason", () => {
    expect(savedAnswerQuestion("Saved answer to “Notice period?”")).toBe("Notice period?");
    expect(savedAnswerQuestion("From your profile")).toBeUndefined();
  });
  it("keeps the newest value per field and links saved answers", () => {
    const recap = answerRecap([
      { fieldId: "a", label: "Email", value: "old@x.com", source: "profile", reason: "Profile email" },
      { fieldId: "b", label: "Notice", value: "30 days", source: "answer", reason: "Saved answer to “Notice period”" },
      { fieldId: "a", label: "Email", value: "new@x.com", source: "profile", reason: "Profile email" },
    ]);
    expect(recap).toEqual([
      { fieldId: "a", question: "Email", value: "new@x.com", source: "profile" },
      { fieldId: "b", question: "Notice", value: "30 days", source: "answer", answerQuestion: "Notice period" },
    ]);
  });
  it("caps the recap", () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ fieldId: `f${i}`, label: "L", value: "v", source: "profile" as const, reason: "" }));
    expect(answerRecap(many, 5)).toHaveLength(5);
  });
  it("an AI value never links to a saved answer", () => {
    expect(answerRecap([{ fieldId: "a", label: "Why", value: "x", source: "ai", reason: "Saved answer to “Why”" }])[0].answerQuestion).toBeUndefined();
  });
});

describe("completionStats", () => {
  const list = [app("cur", sentAt(new Date(2026, 10, 26, 14))), app("other"), app("y", sentAt(new Date(2026, 10, 25, 9)))];
  it("collects the numbers for the card", () => {
    const s = completionStats({ filled: 14, saved: 2, resumeName: "Acme SRE", applications: list, currentUrl: "https://jobs.example.com/cur", method: "site", now: NOW });
    expect(s).toMatchObject({ filled: 14, saved: 2, resumeName: "Acme SRE", appliedToday: 1, headline: "Application sent" });
    expect(s.stillOpen.map((a) => a.id)).toEqual(["other"]);
  });
  it.each([["manual", "Logged as sent"], ["autopilot", "Sent by Autopilot"], ["site", "Application sent"], [undefined, "Application sent"]] as const)(
    "headline for %s", (method, headline) => { expect(completionStats({ filled: 0, saved: 0, applications: [], method, now: NOW }).headline).toBe(headline); });
  it("never reports negative numbers and omits a missing résumé", () => {
    const s = completionStats({ filled: -1, saved: -2, applications: [], now: NOW });
    expect(s.filled).toBe(0); expect(s.saved).toBe(0); expect("resumeName" in s).toBe(false);
  });
  it("plural", () => { expect(plural(1, "answer")).toBe("1 answer"); expect(plural(0, "answer")).toBe("0 answers"); expect(plural(2, "entry", "entries")).toBe("2 entries"); });
});

describe("resumeDownload (#11)", () => {
  it.each([
    [{ fileName: "cv.pdf", mimeType: "application/pdf" }, "Download PDF", true],
    [{ fileName: "cv.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }, "Download DOCX", false],
    [{ fileName: "cv.txt", mimeType: "text/plain" }, "Download TXT", false],
    [{ fileName: "cv.rtf", mimeType: "application/rtf" }, "Download RTF", false],
    [{ fileName: "cv", mimeType: "" }, "Download file", false],
  ] as const)("%j", (file, label, isPdf) => {
    const d = resumeDownload(file);
    expect(d.label).toBe(label); expect(d.isPdf).toBe(isPdf); expect(d.fileName).toBe(file.fileName);
  });
  it("names a nameless PDF", () => { expect(resumeDownload({ fileName: "", mimeType: "application/pdf" }).fileName).toBe("resume.pdf"); });
  it("decodes the exact stored bytes", () => { expect([...decodeBase64("JVBERi0=")]).toEqual([0x25, 0x50, 0x44, 0x46, 0x2d]); });
});

describe("shouldCelebrate", () => {
  it("only with motion allowed and after a send", () => {
    expect(shouldCelebrate(false, "site")).toBe(true);
    expect(shouldCelebrate(true, "site")).toBe(false);
    expect(shouldCelebrate(false, undefined)).toBe(false);
  });
});
