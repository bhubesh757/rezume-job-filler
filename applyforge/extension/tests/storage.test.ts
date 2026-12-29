import { describe, expect, it } from "vitest";
import { CacheManager } from "../src/core/CacheManager";
import { DuplicateApplicationDetector, jobUrlHash, normalizeJobUrl } from "../src/core/DuplicateApplicationDetector";
import { ChromeStore, MemoryStore } from "../src/core/storage";

class Clock { t = 0; now() { return this.t; } }

describe("CacheManager", () => {
  it("returns values before the TTL and drops them after", async () => {
    const clock = new Clock();
    const store = new MemoryStore();
    const cache = new CacheManager(store, clock);
    await cache.set("k", { a: 1 }, 1000);
    expect(await cache.get("k")).toEqual({ a: 1 });
    clock.t = 999;
    expect(await cache.get("k")).toEqual({ a: 1 });
    clock.t = 1000;
    expect(await cache.get("k")).toBeUndefined();
    expect(store.size).toBe(0);
  });
  it("null TTL never expires; delete removes", async () => {
    const clock = new Clock();
    const cache = new CacheManager(new MemoryStore(), clock);
    await cache.set("p", "v", null);
    clock.t = 1e12;
    expect(await cache.get("p")).toBe("v");
    await cache.delete("p");
    expect(await cache.get("p")).toBeUndefined();
  });
  it("getOrSet computes once while fresh", async () => {
    const cache = new CacheManager(new MemoryStore(), new Clock());
    let n = 0;
    const f = async () => ++n;
    expect(await cache.getOrSet("x", 100, f)).toBe(1);
    expect(await cache.getOrSet("x", 100, f)).toBe(1);
  });
  it("rejects a bad TTL", async () => {
    await expect(new CacheManager(new MemoryStore()).set("x", 1, -5)).rejects.toThrow();
  });
  it("MemoryStore stores copies", async () => {
    const s = new MemoryStore();
    const obj = { a: [1] };
    await s.set("o", obj);
    obj.a.push(2);
    expect(await s.get("o")).toEqual({ a: [1] });
  });
  it("ChromeStore wraps a storage area", async () => {
    const data: Record<string, unknown> = {};
    const area = { get: async (k: string) => ({ [k]: data[k] }), set: async (o: Record<string, unknown>) => { Object.assign(data, o); }, remove: async (k: string) => { delete data[k]; } } as unknown as chrome.storage.StorageArea;
    const s = new ChromeStore(area);
    await s.set("a", 1);
    expect(await s.get("a")).toBe(1);
    await s.remove("a");
    expect(await s.get("a")).toBeUndefined();
  });
});

describe("DuplicateApplicationDetector", () => {
  it("normalizes job URLs", () => {
    expect(normalizeJobUrl("https://Jobs.Lever.co/acme/123/apply?utm_source=x&lever-source=y#top")).toBe("https://jobs.lever.co/acme/123");
    expect(normalizeJobUrl("https://boards.greenhouse.io/acme/jobs/9?gh_src=abc&b=2&a=1")).toBe("https://boards.greenhouse.io/acme/jobs/9?a=1&b=2");
    expect(normalizeJobUrl("not a url ")).toBe("not a url");
    expect(jobUrlHash("https://x.test/a/")).toBe(jobUrlHash("https://x.test/a?utm_medium=e"));
  });
  it("remembers submitted jobs and forgets on request", async () => {
    const d = new DuplicateApplicationDetector(new MemoryStore(), new Clock());
    expect(await d.isDuplicate("https://x.test/job/1")).toBe(false);
    const hash = await d.markSubmitted("https://x.test/job/1?utm_source=li");
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(await d.isDuplicate("https://x.test/job/1")).toBe(true);
    expect(await d.isDuplicate("https://x.test/job/2")).toBe(false);
    expect(await d.count()).toBe(1);
    await d.forget("https://x.test/job/1");
    expect(await d.isDuplicate("https://x.test/job/1")).toBe(false);
  });
  it("stores only hashes, never raw URLs", async () => {
    const store = new MemoryStore();
    await new DuplicateApplicationDetector(store).markSubmitted("https://x.test/job/secret-name");
    expect(JSON.stringify(await store.get("af.submitted"))).not.toContain("secret-name");
  });
});
