// v0.9: the JSON backup includes every stored key except the API connection (access token).
import { afterEach, describe, expect, it, vi } from "vitest";
import { ALL_STORAGE_KEYS, BACKUP_EXCLUDED_KEYS, exportLocalData } from "../resume/storage.ts";

afterEach(() => vi.unstubAllGlobals());

describe("exportLocalData", () => {
  it("reads chrome.storage, keeps every non-secret key and never the connection", async () => {
    const store: Record<string, unknown> = Object.fromEntries(ALL_STORAGE_KEYS.map((k) => [k, { key: k }]));
    store["rezume.connection.v1"] = { apiUrl: "https://api.example.test", accessToken: "secret-token-value" };
    const get = vi.fn(async (keys: string[]) => Object.fromEntries(keys.map((k) => [k, store[k]])));
    vi.stubGlobal("chrome", { storage: { local: { get } } });
    const backup = await exportLocalData(new Date(Date.UTC(2026, 10, 22)));
    expect(get).toHaveBeenCalledWith(expect.not.arrayContaining(["rezume.connection.v1"]));
    expect(backup).toMatchObject({ app: "rezume-job-filler", format: 1, exportedAt: "2026-11-22T00:00:00.000Z" });
    expect(Object.keys(backup.data).sort()).toEqual(ALL_STORAGE_KEYS.filter((k) => !BACKUP_EXCLUDED_KEYS.includes(k)).sort());
    expect(JSON.stringify(backup)).not.toContain("secret-token-value");
  });

  it("omits keys that were never written", async () => {
    vi.stubGlobal("chrome", { storage: { local: { get: async () => ({ "rezume.profile.v1": { id: "p" } }) } } });
    const backup = await exportLocalData();
    expect(backup.data).toEqual({ "rezume.profile.v1": { id: "p" } });
  });

  it("the connection key is excluded and is still a stored key (so Delete covers it)", () => {
    expect(BACKUP_EXCLUDED_KEYS).toContain("rezume.connection.v1");
    expect(ALL_STORAGE_KEYS).toContain("rezume.connection.v1");
  });
});
