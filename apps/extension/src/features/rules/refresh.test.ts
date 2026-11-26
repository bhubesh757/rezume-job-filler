// Remote rules refresh (#17): 6-hour throttle, ETag / 304, storage cache, fallbacks — with fake fetch and storage.
import { describe, expect, it } from "vitest";
import { RULES_CACHE_KEY as CONTRACT_KEY } from "../journey/contracts";
import { CONNECTION_KEY } from "../connection/apiConfig";
import { apiBaseFrom, asCacheEntry, precheckRules, refreshRules, RULES_CACHE_KEY, RULES_REFRESH_MS, shouldRefresh, type RulesRefreshDeps, type RulesResponse } from "./refresh";

const HOUR = 60 * 60 * 1000;
const T0 = Date.UTC(2026, 10, 26, 6, 0, 0);
const BUNDLE = { schema: 1, version: "2026.11.26-3", issuedAt: "2026-11-26T05:00:00Z", atsHosts: [], atsMarkers: [], portals: [], questionSynonyms: {} };

function fakes(opts: { connection?: unknown; cache?: unknown; respond?: (url: string, headers: Record<string, string>) => RulesResponse | Promise<RulesResponse>; now?: number; storageFails?: boolean } = {}) {
  const store: Record<string, unknown> = {};
  if (opts.connection !== undefined) store[CONNECTION_KEY] = opts.connection;
  if (opts.cache !== undefined) store[RULES_CACHE_KEY] = opts.cache;
  const calls: Array<{ url: string; headers: Record<string, string> }> = [];
  const writes: Array<Record<string, unknown>> = [];
  const deps: RulesRefreshDeps = {
    now: () => opts.now ?? T0,
    fetch: async (url, init) => {
      calls.push({ url, headers: init.headers });
      if (!opts.respond) throw new Error("offline");
      return opts.respond(url, init.headers);
    },
    storage: {
      get: async (key) => { if (opts.storageFails) throw new Error("no storage"); return key in store ? { [key]: store[key] } : {}; },
      set: async (items) => { writes.push(items); Object.assign(store, items); },
    },
  };
  return { deps, calls, writes, store };
}
const response = (status: number, body = "", headers: Record<string, string> = {}): RulesResponse => ({
  status, text: async () => body, headers: { get: (n) => headers[n.toLowerCase()] ?? null },
});
const API = { baseUrl: "https://rezume-api.example.test", accessToken: "tok-123" };

describe("rules cache key", () => {
  it("equals the shared contract's RULES_CACHE_KEY", () => {
    expect(RULES_CACHE_KEY).toBe(CONTRACT_KEY);
  });
});

describe("shouldRefresh", () => {
  it.each<[string, Parameters<typeof shouldRefresh>[0], number, boolean]>([
    ["no cache", undefined, T0, true],
    ["checked just now", { checkedAt: T0 }, T0, false],
    ["checked 5 h 59 m ago", { checkedAt: T0 - 6 * HOUR + 60_000 }, T0, false],
    ["checked exactly 6 h ago", { checkedAt: T0 - 6 * HOUR }, T0, true],
    ["checked a day ago", { checkedAt: T0 - 24 * HOUR }, T0, true],
    ["checkedAt far in the future (clock moved back)", { checkedAt: T0 + 2 * HOUR }, T0, true],
    ["checkedAt slightly in the future", { checkedAt: T0 + 60_000 }, T0, false],
  ])("%s", (_name, entry, now, expected) => {
    expect(shouldRefresh(entry, now)).toBe(expected);
  });
  it("the interval is 6 hours", () => {
    expect(RULES_REFRESH_MS).toBe(6 * HOUR);
  });
});

describe("asCacheEntry / apiBaseFrom / precheckRules", () => {
  it("drops malformed cache entries", () => {
    expect(asCacheEntry(undefined)).toBeUndefined();
    expect(asCacheEntry("x")).toBeUndefined();
    expect(asCacheEntry([])).toBeUndefined();
    expect(asCacheEntry({ checkedAt: "yesterday" })).toBeUndefined();
    expect(asCacheEntry({ checkedAt: Number.NaN })).toBeUndefined();
  });
  it("keeps only known, well-typed fields", () => {
    expect(asCacheEntry({ checkedAt: 5, etag: 7, version: "v", fetchedAt: 4, extra: true, bundle: { a: 1 } })).toEqual({ checkedAt: 5, version: "v", fetchedAt: 4, bundle: { a: 1 } });
  });
  it.each<[string, unknown, string | undefined]>([
    ["nothing saved", undefined, undefined],
    ["empty base URL", { baseUrl: "  ", accessToken: "" }, undefined],
    ["plain http to a remote host", { baseUrl: "http://api.example.test" }, undefined],
    ["credentials in the URL", { baseUrl: "https://u:p@api.example.test" }, undefined],
    ["not a URL", { baseUrl: "api" }, undefined],
    ["https remote", { baseUrl: "https://api.example.test/" }, "https://api.example.test"],
    ["http localhost", { baseUrl: "http://localhost:8787" }, "http://localhost:8787"],
  ])("API base: %s", (_name, stored, expected) => {
    expect(apiBaseFrom(stored)?.baseUrl).toBe(expected);
  });
  it.each<[string, string, boolean]>([
    ["valid", JSON.stringify(BUNDLE), true],
    ["not JSON", "<html>", false],
    ["an array", "[]", false],
    ["schema 2", JSON.stringify({ ...BUNDLE, schema: 2 }), false],
    ["no version", JSON.stringify({ ...BUNDLE, version: undefined }), false],
    ["too large", JSON.stringify({ ...BUNDLE, pad: "x".repeat(300 * 1024) }), false],
  ])("precheck: %s", (_name, text, ok) => {
    expect(precheckRules(text).ok).toBe(ok);
  });
});

describe("refreshRules", () => {
  it("never fetches (or writes) when no API is configured", async () => {
    const f = fakes({ respond: () => response(200, JSON.stringify(BUNDLE)) });
    expect((await refreshRules(f.deps)).status).toBe("no_api");
    expect(f.calls).toEqual([]);
    expect(f.writes).toEqual([]);
  });
  it("downloads, caches with the ETag and sends the access header", async () => {
    const f = fakes({ connection: API, respond: () => response(200, JSON.stringify(BUNDLE), { etag: '"abc"' }) });
    const r = await refreshRules(f.deps);
    expect(r.status).toBe("updated");
    expect(f.calls[0].url).toBe("https://rezume-api.example.test/api/rules");
    expect(f.calls[0].headers["x-rezume-access"]).toBe("tok-123");
    expect(f.calls[0].headers["if-none-match"]).toBeUndefined();
    expect(f.store[RULES_CACHE_KEY]).toEqual({ bundle: BUNDLE, version: "2026.11.26-3", etag: '"abc"', fetchedAt: T0, checkedAt: T0 });
  });
  it("skips the network when the last check is under 6 hours old", async () => {
    const f = fakes({ connection: API, cache: { checkedAt: T0 - HOUR, bundle: BUNDLE, etag: '"abc"' }, respond: () => response(200, "{}") });
    expect((await refreshRules(f.deps)).status).toBe("fresh");
    expect(f.calls).toEqual([]);
  });
  it("force refreshes even when fresh", async () => {
    const f = fakes({ connection: API, cache: { checkedAt: T0 - HOUR, bundle: BUNDLE, etag: '"abc"' }, respond: () => response(304) });
    expect((await refreshRules(f.deps, { force: true })).status).toBe("not_modified");
    expect(f.calls.length).toBe(1);
  });
  it("sends If-None-Match and keeps the cached bundle on 304", async () => {
    const f = fakes({ connection: API, cache: { checkedAt: T0 - 7 * HOUR, fetchedAt: T0 - 7 * HOUR, bundle: BUNDLE, version: BUNDLE.version, etag: '"abc"', error: "HTTP 500" }, respond: () => response(304) });
    const r = await refreshRules(f.deps);
    expect(r.status).toBe("not_modified");
    expect(f.calls[0].headers["if-none-match"]).toBe('"abc"');
    expect(f.store[RULES_CACHE_KEY]).toEqual({ bundle: BUNDLE, version: BUNDLE.version, etag: '"abc"', fetchedAt: T0, checkedAt: T0 });
  });
  it("does not send If-None-Match when nothing is cached (a 304 then counts as a failure)", async () => {
    const f = fakes({ connection: API, cache: { checkedAt: T0 - 7 * HOUR, etag: '"abc"' }, respond: () => response(304) });
    const r = await refreshRules(f.deps);
    expect(f.calls[0].headers["if-none-match"]).toBeUndefined();
    expect(r.status).toBe("failed");
  });
  it("keeps the previous bundle on a server error and remembers the attempt", async () => {
    const f = fakes({ connection: API, cache: { checkedAt: T0 - 7 * HOUR, bundle: BUNDLE, etag: '"abc"' }, respond: () => response(503) });
    const r = await refreshRules(f.deps);
    expect(r.status).toBe("failed");
    expect(f.store[RULES_CACHE_KEY]).toEqual({ bundle: BUNDLE, etag: '"abc"', checkedAt: T0, error: "HTTP 503" });
    expect((await refreshRules(f.deps)).status).toBe("fresh");
  });
  it("keeps the previous bundle on a network error", async () => {
    const f = fakes({ connection: API, cache: { checkedAt: T0 - 7 * HOUR, bundle: BUNDLE } });
    const r = await refreshRules(f.deps);
    expect(r.status).toBe("failed");
    expect((f.store[RULES_CACHE_KEY] as { bundle: unknown; error: string })).toMatchObject({ bundle: BUNDLE, error: "network error", checkedAt: T0 });
  });
  it("does not cache junk: the previous bundle stays", async () => {
    const f = fakes({ connection: API, cache: { checkedAt: T0 - 7 * HOUR, bundle: BUNDLE }, respond: () => response(200, "<html>captive portal</html>") });
    const r = await refreshRules(f.deps);
    expect(r).toMatchObject({ status: "failed", error: "rules are not JSON" });
    expect((f.store[RULES_CACHE_KEY] as { bundle: unknown }).bundle).toEqual(BUNDLE);
  });
  it("a failure with no previous cache stores only the attempt (bundled rules stay in force)", async () => {
    const f = fakes({ connection: API, respond: () => response(404) });
    await refreshRules(f.deps);
    expect(f.store[RULES_CACHE_KEY]).toEqual({ checkedAt: T0, error: "HTTP 404" });
  });
  it("ignores an oversized ETag header", async () => {
    const f = fakes({ connection: API, respond: () => response(200, JSON.stringify(BUNDLE), { etag: `"${"e".repeat(300)}"` }) });
    await refreshRules(f.deps);
    expect((f.store[RULES_CACHE_KEY] as { etag?: string }).etag).toBeUndefined();
  });
  it("omits the access header when no token is saved", async () => {
    const f = fakes({ connection: { baseUrl: "http://127.0.0.1:8787", accessToken: "" }, respond: () => response(200, JSON.stringify(BUNDLE)) });
    await refreshRules(f.deps);
    expect(f.calls[0].url).toBe("http://127.0.0.1:8787/api/rules");
    expect(f.calls[0].headers["x-rezume-access"]).toBeUndefined();
  });
  it("reports failure without throwing when storage is unavailable", async () => {
    const f = fakes({ connection: API, storageFails: true, respond: () => response(200, JSON.stringify(BUNDLE)) });
    expect((await refreshRules(f.deps)).status).toBe("failed");
    expect(f.calls).toEqual([]);
  });
  it("survives a storage write failure", async () => {
    const f = fakes({ connection: API, respond: () => response(200, JSON.stringify(BUNDLE)) });
    f.deps.storage.set = async () => { throw new Error("quota"); };
    expect((await refreshRules(f.deps)).status).toBe("updated");
  });
});

describe("refreshRules size guard (review)", () => {
  it("refuses a body whose content-length is over the cap without reading it", async () => {
    let read = false;
    const f = fakes({ connection: { baseUrl: "http://127.0.0.1:8787", accessToken: "" }, respond: () => ({ status: 200, headers: { get: (n: string) => (n.toLowerCase() === "content-length" ? String(10 * 1024 * 1024) : null) }, text: async () => { read = true; return "{}"; } }) });
    const r = await refreshRules(f.deps);
    expect(r.status).toBe("failed");
    expect(read).toBe(false);
  });
});
