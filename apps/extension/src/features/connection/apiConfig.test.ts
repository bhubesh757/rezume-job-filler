import { afterEach, describe, expect, it, vi } from "vitest";
import { ACCESS_HEADER, CONNECTION_KEY, apiPost, normalizeBaseUrl, originPattern } from "./apiConfig.ts";

describe("normalizeBaseUrl", () => {
  it("accepts https and local http, trimming trailing slashes", () => {
    expect(normalizeBaseUrl(" https://rjf-api.onrender.com/ ")).toEqual({ url: "https://rjf-api.onrender.com" });
    expect(normalizeBaseUrl("http://localhost:8787")).toEqual({ url: "http://localhost:8787" });
    expect(normalizeBaseUrl("http://127.0.0.1:8787/")).toEqual({ url: "http://127.0.0.1:8787" });
  });

  it("rejects remote http, credentials in the URL, and junk", () => {
    expect("error" in normalizeBaseUrl("http://rjf-api.onrender.com")).toBe(true);
    expect("error" in normalizeBaseUrl("https://user:pw@rjf-api.onrender.com")).toBe(true);
    expect("error" in normalizeBaseUrl("not a url")).toBe(true);
  });
});

describe("originPattern", () => {
  it("builds a Chrome host permission pattern", () => {
    expect(originPattern("https://rjf-api.onrender.com")).toBe("https://rjf-api.onrender.com/*");
  });
});

describe("apiPost", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  function stubStorage(value: unknown) {
    const store = new Map<string, string>([[CONNECTION_KEY, JSON.stringify(value)]]);
    vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k), clear: () => store.clear() });
  }

  it("sends the access header to the saved base URL", async () => {
    stubStorage({ baseUrl: "https://rjf-api.onrender.com", accessToken: "test-token" });
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(apiPost("/api/ats", { a: 1 })).resolves.toEqual({ ok: true });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://rjf-api.onrender.com/api/ats");
    expect((init.headers as Record<string, string>)[ACCESS_HEADER]).toBe("test-token");
  });

  it("surfaces the server's safe error message", async () => {
    stubStorage({ baseUrl: "http://localhost:8787", accessToken: "" });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ message: "Missing or incorrect access token." }), { status: 401 })));
    await expect(apiPost("/api/tailor", {})).rejects.toThrow("Missing or incorrect access token.");
  });

  it("explains unreachable APIs without leaking request data", async () => {
    stubStorage({ baseUrl: "https://rjf-api.onrender.com", accessToken: "" });
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    await expect(apiPost("/api/tailor", { secret: "resume text" })).rejects.toThrow(/Could not reach the API/);
  });
});
