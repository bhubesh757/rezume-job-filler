import { afterEach, describe, expect, it, vi } from "vitest";
import { ALL_STORAGE_KEYS, deleteAllLocalData } from "./storage";

afterEach(() => vi.unstubAllGlobals());

describe("deleteAllLocalData", () => {
  it("removes every known key from chrome.storage.local", async () => {
    const remove = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("chrome", { storage: { local: { remove } } });
    expect(await deleteAllLocalData()).toBe(true);
    expect(remove).toHaveBeenCalledWith([...ALL_STORAGE_KEYS]);
    expect(ALL_STORAGE_KEYS.length).toBeGreaterThanOrEqual(2);
  });
  it("reports failure when chrome storage throws", async () => {
    vi.stubGlobal("chrome", { storage: { local: { remove: vi.fn().mockRejectedValue(new Error("x")) } } });
    expect(await deleteAllLocalData()).toBe(false);
  });
  it("clears localStorage fallback", async () => {
    const removeItem = vi.fn();
    vi.stubGlobal("localStorage", { removeItem });
    expect(await deleteAllLocalData()).toBe(true);
    for (const key of ALL_STORAGE_KEYS) expect(removeItem).toHaveBeenCalledWith(key);
  });
});
