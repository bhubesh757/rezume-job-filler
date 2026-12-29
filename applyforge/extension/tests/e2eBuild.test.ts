// Gap 6: the e2e build variant (dist-e2e/) may reach 127.0.0.1 on any port and pin the target tab; the production
// manifest and build stay unchanged.
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
// @ts-expect-error plain .mjs build helper without types
import { E2E_HOST, e2eManifest } from "../scripts/manifest.mjs";
import { ChromeTabBridge, E2E_TAB_KEY, e2ePinnedTab } from "../src/background/tabs";

const root = join(__dirname, "..");
const prod = JSON.parse(readFileSync(join(root, "public", "manifest.json"), "utf8"));

describe("e2e manifest variant", () => {
  it("production manifest has no wildcard-port 127.0.0.1 permission", () => {
    expect(prod.host_permissions).toEqual(["http://localhost:8000/*", "http://127.0.0.1:8000/*"]);
    expect(prod.host_permissions).not.toContain(E2E_HOST);
    expect(prod.content_security_policy.extension_pages).not.toContain("127.0.0.1:*");
  });
  it("adds http://127.0.0.1/* and the matching connect-src only in the e2e copy", () => {
    const before = JSON.stringify(prod);
    const e2e = e2eManifest(prod);
    expect(JSON.stringify(prod)).toBe(before);   // input not mutated
    expect(E2E_HOST).toBe("http://127.0.0.1/*");
    expect(e2e.host_permissions).toEqual([...prod.host_permissions, "http://127.0.0.1/*"]);
    expect(e2e.content_security_policy.extension_pages).toContain("connect-src 'self' http://127.0.0.1:*");
    expect(e2e.name).toMatch(/e2e/i);
    expect({ ...e2e, name: prod.name, host_permissions: prod.host_permissions, content_security_policy: prod.content_security_policy }).toEqual(prod);
  });
  it("package.json has build:e2e writing dist-e2e", () => {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    expect(pkg.scripts["build:e2e"]).toContain("e2e");
  });
});

describe("ChromeTabBridge pinned tab (e2e seam)", () => {
  afterEach(() => vi.unstubAllGlobals());
  function fakeChrome(session: Record<string, unknown>) {
    const chromeFake = {
      tabs: { query: vi.fn(async () => [{ id: 1, url: "chrome-extension://x/sidepanel.html" }]), get: vi.fn(async (id: number) => ({ id, url: "http://127.0.0.1:5555/greenhouse/apply.html" })) },
      storage: { session: { get: vi.fn(async (k: string) => (k in session ? { [k]: session[k] } : {})) } },
    };
    vi.stubGlobal("chrome", chromeFake);
    return chromeFake;
  }
  it("without the seam the active tab is used (production)", async () => {
    const c = fakeChrome({ [E2E_TAB_KEY]: 42 });
    expect(await new ChromeTabBridge().activeTab()).toEqual({ id: 1, url: "chrome-extension://x/sidepanel.html" });
    expect(c.tabs.get).not.toHaveBeenCalled();
  });
  it("with the seam a pinned tab id wins; no pin falls back to the active tab", async () => {
    let c = fakeChrome({ [E2E_TAB_KEY]: 42 });
    expect(await new ChromeTabBridge({ pinnedTabId: e2ePinnedTab }).activeTab()).toEqual({ id: 42, url: "http://127.0.0.1:5555/greenhouse/apply.html" });
    c = fakeChrome({});
    expect(await new ChromeTabBridge({ pinnedTabId: e2ePinnedTab }).activeTab()).toMatchObject({ id: 1 });
    expect(c.tabs.get).not.toHaveBeenCalled();
  });
});
