import { describe, expect, it, vi } from "vitest";
import { ApiClient, ApiError, OfflineError, isOffline } from "../src/core/ApiClient";
import { ApplicationTracker } from "../src/core/ApplicationTracker";
import { MemoryStore } from "../src/core/storage";
import { HealthMonitor } from "../src/background/health";

const json = (status: number, body: unknown) => new Response(body === undefined ? "" : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
function client(fetchImpl: typeof fetch, token: string | undefined = "tok", timeoutMs?: number) {
  return new ApiClient({ baseUrl: () => "http://localhost:8000/", token: () => token, fetchImpl, timeoutMs });
}
const appIn = { job_url: "https://x.test/j/1", company: "Example", title: "Engineer", platform: "generic", form_fingerprint: "fp", status: "approved" as const, approved_at: "2026-01-01T00:00:00Z" };

describe("ApiClient", () => {
  it("sends JSON with the bearer token to /v1 paths", async () => {
    const f = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => json(200, { mappings: [], template_hit: true }));
    const r = await client(f as unknown as typeof fetch).mapForm("lever", "https://jobs.lever.co/x", []);
    expect(r.template_hit).toBe(true);
    const [url, init] = f.mock.calls[0];
    expect(url).toBe("http://localhost:8000/v1/forms/map");
    expect(init!.method).toBe("POST");
    expect((init!.headers as Record<string, string>).Authorization).toBe("Bearer tok");
    expect(JSON.parse(init!.body as string)).toEqual({ platform: "lever", url: "https://jobs.lever.co/x", fields: [] });
  });
  it("auth and health calls carry no token", async () => {
    const f = vi.fn(async () => json(200, { access_token: "a", token_type: "bearer", expires_in: 3600 }));
    await client(f as unknown as typeof fetch).login("asha@example.test", "pw");
    await client(f as unknown as typeof fetch).ready();
    for (const call of f.mock.calls as unknown as Array<[string, RequestInit]>) expect((call[1].headers as Record<string, string>).Authorization).toBeUndefined();
  });
  it("maps HTTP errors to ApiError with the detail", async () => {
    const f = async () => json(409, { detail: "duplicate", existing_id: "a1" });
    await expect(client(f as unknown as typeof fetch).createApplication(appIn)).rejects.toMatchObject({ status: 409, detail: "duplicate" });
  });
  it("network failure -> OfflineError", async () => {
    const f = async () => { throw new TypeError("Failed to fetch"); };
    const e = await client(f as unknown as typeof fetch).getProfile().catch((x) => x);
    expect(e).toBeInstanceOf(OfflineError);
    expect(isOffline(e)).toBe(true);
  });
  it("times out after the configured limit (8 s default)", async () => {
    const f = (_u: unknown, init: RequestInit) => new Promise<Response>((_, reject) => init.signal!.addEventListener("abort", () => reject(new Error("aborted"))));
    const e = await client(f as unknown as typeof fetch, "t", 30).listApplications().catch((x) => x);
    expect(e).toBeInstanceOf(OfflineError);
    expect(String(e.message)).toContain("did not answer");
    expect(new ApiClient({ baseUrl: () => "x", token: () => undefined })).toBeTruthy();
  });
  it("encodes query and path parameters", async () => {
    const f = vi.fn(async () => json(200, []));
    await client(f as unknown as typeof fetch).listApplications("submitted");
    await client(f as unknown as typeof fetch).patchApplication("a/b", "withdrawn");
    expect((f.mock.calls as unknown as Array<[string]>).map((c) => c[0])).toEqual(["http://localhost:8000/v1/applications?status=submitted", "http://localhost:8000/v1/applications/a%2Fb"]);
  });
  it("ApiError message", () => { expect(new ApiError(500, { x: 1 }).message).toContain("500"); });
});

describe("ApplicationTracker", () => {
  it("creates through the API and keeps a local copy", async () => {
    const f = async () => json(201, { id: "a1", ...appIn });
    const store = new MemoryStore();
    const t = new ApplicationTracker(client(f as unknown as typeof fetch), store);
    expect(await t.create(appIn)).toMatchObject({ ok: true, application: { id: "a1" } });
    expect(await store.get("af.applications")).toHaveLength(1);
  });
  it("409 -> duplicate with existing id", async () => {
    const f = async () => new Response(JSON.stringify({ detail: "duplicate", existing_id: "a0" }), { status: 409 });
    expect(await new ApplicationTracker(client(f as unknown as typeof fetch), new MemoryStore()).create(appIn)).toEqual({ ok: false, duplicate: true, existing_id: "a0" });
  });
  it("offline: records locally as pending_sync and lists it", async () => {
    const f = async () => { throw new TypeError("offline"); };
    const t = new ApplicationTracker(client(f as unknown as typeof fetch), new MemoryStore());
    const r = await t.create(appIn);
    expect(r.ok && r.application.pending_sync).toBe(true);
    const id = r.ok ? r.application.id : "";
    expect(await t.setStatus(id, "submitted")).toMatchObject({ status: "submitted" });
    expect(await t.list("submitted")).toHaveLength(1);
    expect(await t.list("failed")).toHaveLength(0);
  });
  it("online list merges unsynced local records", async () => {
    let online = false;
    const f = async (url: string) => { if (!online) throw new TypeError("offline"); return json(200, url.includes("applications") ? [{ id: "srv", ...appIn }] : {}); };
    const t = new ApplicationTracker(client(f as unknown as typeof fetch), new MemoryStore());
    await t.create(appIn);
    online = true;
    expect((await t.list()).map((a) => a.id)).toEqual([expect.stringMatching(/^local-/), "srv"]);
  });
  it("other API errors propagate", async () => {
    const f = async () => json(500, { detail: "boom" });
    await expect(new ApplicationTracker(client(f as unknown as typeof fetch), new MemoryStore()).create(appIn)).rejects.toBeInstanceOf(ApiError);
  });
});

describe("HealthMonitor", () => {
  it("sets the badge from /readyz", async () => {
    const badge = { set: vi.fn() };
    let up = true;
    const api = { ready: async () => { if (!up) throw new OfflineError(); return {}; } } as unknown as ApiClient;
    const h = new HealthMonitor(api, badge, 60_000, () => 42);
    expect(await h.check()).toEqual({ online: true, checkedAt: 42 });
    expect(badge.set).toHaveBeenLastCalledWith("", "#2e7d32");
    up = false;
    expect((await h.check()).online).toBe(false);
    expect(badge.set).toHaveBeenLastCalledWith("OFF", "#c62828");
    expect(h.current().online).toBe(false);
  });
  it("pings every interval until stopped", async () => {
    vi.useFakeTimers();
    const ready = vi.fn(async () => ({}));
    const h = new HealthMonitor({ ready } as unknown as ApiClient, { set: () => undefined }, 60_000);
    h.start(); h.start();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(ready).toHaveBeenCalledTimes(3);
    h.stop();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(ready).toHaveBeenCalledTimes(3);
    vi.useRealTimers();
  });
});
