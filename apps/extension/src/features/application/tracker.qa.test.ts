// Application tracker (acceptance area 5): posting identity, upsert, submitted marking, removal.
import { describe, expect, it } from "vitest";
import { markSubmitted, postingKey, removeApplication, upsertApplication, type ApplicationRecord } from "./tracker.ts";

const at = (minute: number) => new Date(Date.UTC(2026, 10, 21, 9, minute, 0));
const base = { url: "https://jobs.example.test/careers/req-1001", title: "Platform Engineer", company: "Acme Example" };

describe("postingKey: one posting, one key", () => {
  it.each([
    ["https://jobs.example.test/careers/req-1001", "jobs.example.test/careers/req-1001"],
    ["https://Jobs.Example.test/Careers/Req-1001/", "jobs.example.test/careers/req-1001"],
    ["https://jobs.example.test/careers/req-1001?utm_source=mail&ref=abc", "jobs.example.test/careers/req-1001"],
    ["https://jobs.example.test/careers/req-1001#apply", "jobs.example.test/careers/req-1001"],
    ["http://jobs.example.test/careers/req-1001", "jobs.example.test/careers/req-1001"],
    ["https://example.test/", "example.test"],
    ["https://example.test", "example.test"],
  ])("%j -> %j", (url, key) => {
    expect(postingKey(url)).toBe(key);
  });

  it.each([
    ["not a url", "not a url"],
    ["Relative/Path", "relative/path"],
  ])("an unparseable value %j is used lower-cased", (raw, key) => {
    expect(postingKey(raw)).toBe(key);
  });

  it("different paths on the same host are different postings", () => {
    expect(postingKey("https://jobs.example.test/careers/req-1001")).not.toBe(postingKey("https://jobs.example.test/careers/req-1002"));
  });

  it("different hosts with the same path are different postings", () => {
    expect(postingKey("https://a.example.test/job/1")).not.toBe(postingKey("https://b.example.test/job/1"));
  });
});

describe("upsertApplication: refreshing a page does not create a second entry", () => {
  it("a new posting starts in progress with no submission", () => {
    const [record] = upsertApplication([], base, at(1));
    expect(record).toMatchObject({ status: "in_progress", title: "Platform Engineer", company: "Acme Example", filledCount: 0, startedAt: at(1).toISOString(), updatedAt: at(1).toISOString() });
    expect(record.submittedAt).toBeUndefined();
    expect(record.id.length).toBeGreaterThan(8);
  });

  it("a second visit with a query string updates the same record", () => {
    const first = upsertApplication([], base, at(1));
    const second = upsertApplication(first, { ...base, url: `${base.url}?src=refresh` }, at(9));
    expect(second).toHaveLength(1);
    expect(second[0]).toMatchObject({ id: first[0].id, startedAt: at(1).toISOString(), updatedAt: at(9).toISOString() });
  });

  it("a blank title or company on the revisit keeps the earlier values", () => {
    const first = upsertApplication([], base, at(1));
    const second = upsertApplication(first, { ...base, title: "", company: "" }, at(2));
    expect(second[0]).toMatchObject({ title: "Platform Engineer", company: "Acme Example" });
  });

  it("a new title or company on the revisit replaces the earlier values", () => {
    const first = upsertApplication([], base, at(1));
    const second = upsertApplication(first, { ...base, title: "Staff Platform Engineer" }, at(2));
    expect(second[0].title).toBe("Staff Platform Engineer");
  });

  it.each([
    [[5, 3], 5],
    [[5, 9], 9],
    [[0, 0], 0],
  ])("filled count after visits %j is the highest seen (%d)", (counts, expected) => {
    let list: ApplicationRecord[] = [];
    counts.forEach((filledCount, i) => { list = upsertApplication(list, { ...base, filledCount }, at(i)); });
    expect(list[0].filledCount).toBe(expected);
  });

  it("keeps the résumé that was attached unless a new one is given", () => {
    const first = upsertApplication([], { ...base, resumeVersionId: "v-1", resumeName: "Riley_Quinn_Platform.pdf" }, at(1));
    const second = upsertApplication(first, base, at(2));
    expect(second[0]).toMatchObject({ resumeVersionId: "v-1", resumeName: "Riley_Quinn_Platform.pdf" });
    const third = upsertApplication(second, { ...base, resumeVersionId: "v-2", resumeName: "Riley_Quinn_Platform_v2.pdf" }, at(3));
    expect(third[0].resumeVersionId).toBe("v-2");
  });

  it("a different posting is added in front of the existing ones", () => {
    const first = upsertApplication([], base, at(1));
    const second = upsertApplication(first, { url: "https://jobs.example.test/careers/req-2002", title: "Data Engineer", company: "Acme Example" }, at(2));
    expect(second.map((r) => r.title)).toEqual(["Data Engineer", "Platform Engineer"]);
  });

  it("does not change the list it was given", () => {
    const first = upsertApplication([], base, at(1));
    const snapshot = JSON.stringify(first);
    upsertApplication(first, { ...base, filledCount: 7 }, at(2));
    expect(JSON.stringify(first)).toBe(snapshot);
  });

  it("a submitted posting stays submitted when the page is seen again", () => {
    const sent = markSubmitted(upsertApplication([], base, at(1)), base.url, at(5));
    const again = upsertApplication(sent, base, at(6));
    expect(again[0].status).toBe("submitted");
    expect(again[0].submittedAt).toBe(at(5).toISOString());
  });
});

describe("markSubmitted: only after the site confirms the user's own submission", () => {
  it("marks the matching posting, ignoring query strings and case", () => {
    const list = upsertApplication([], base, at(1));
    const done = markSubmitted(list, "https://JOBS.example.test/careers/req-1001/?confirm=1", at(7));
    expect(done[0]).toMatchObject({ status: "submitted", submittedAt: at(7).toISOString(), updatedAt: at(7).toISOString() });
  });

  it("leaves other postings in progress", () => {
    let list = upsertApplication([], base, at(1));
    list = upsertApplication(list, { url: "https://jobs.example.test/careers/req-2002", title: "Data Engineer", company: "Acme" }, at(2));
    const done = markSubmitted(list, base.url, at(3));
    expect(done.find((r) => r.title === "Data Engineer")?.status).toBe("in_progress");
    expect(done.find((r) => r.title === "Platform Engineer")?.status).toBe("submitted");
  });

  it("keeps the first submission time if it is marked again", () => {
    const once = markSubmitted(upsertApplication([], base, at(1)), base.url, at(4));
    const twice = markSubmitted(once, base.url, at(20));
    expect(twice[0].submittedAt).toBe(at(4).toISOString());
  });

  it("an unknown URL changes nothing", () => {
    const list = upsertApplication([], base, at(1));
    expect(markSubmitted(list, "https://elsewhere.example.test/job/9", at(2))).toEqual(list);
  });
});

describe("removeApplication", () => {
  it("removes only the record with that id", () => {
    let list = upsertApplication([], base, at(1));
    list = upsertApplication(list, { url: "https://jobs.example.test/careers/req-2002", title: "Data Engineer", company: "Acme" }, at(2));
    const kept = removeApplication(list, list[0].id);
    expect(kept).toHaveLength(1);
    expect(kept[0].title).toBe("Platform Engineer");
  });

  it("an unknown id changes nothing", () => {
    const list = upsertApplication([], base, at(1));
    expect(removeApplication(list, "no-such-id")).toEqual(list);
  });
});
