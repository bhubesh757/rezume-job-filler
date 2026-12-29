// Static safety checks over the source and manifest.
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(__dirname, "..");
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? files(p) : [p]; });
}
const SRC = files(join(ROOT, "src")).filter((f) => /\.(ts|tsx)$/.test(f));

describe("safety invariants", () => {
  it("only SubmitGuard may click a submit control (allowSubmit: true)", () => {
    const users = SRC.filter((f) => /allowSubmit:\s*true/.test(readFileSync(f, "utf8"))).map((f) => relative(ROOT, f));
    expect(users).toEqual(["src/core/SubmitGuard.ts"]);
  });
  it("no module other than SubmitGuard calls requestSubmit / form.submit()", () => {
    const hits = SRC.filter((f) => /\.requestSubmit\(|\bform\.submit\(\)/.test(readFileSync(f, "utf8")));
    expect(hits).toEqual([]);
  });
  it("manifest keeps minimal permissions and strict CSP", () => {
    const m = JSON.parse(readFileSync(join(ROOT, "public", "manifest.json"), "utf8"));
    expect(m.manifest_version).toBe(3);
    expect(m.name).toBe("ApplyForge");
    expect([...m.permissions].sort()).toEqual(["activeTab", "scripting", "sidePanel", "storage"]);
    expect(m.host_permissions).toEqual(["http://localhost:8000/*", "http://127.0.0.1:8000/*"]);
    // http://127.0.0.1 is for the local practice forms; both are granted only by the Settings button.
    expect(m.optional_host_permissions).toEqual(["https://*/*", "http://127.0.0.1/*"]);
    expect(m.content_scripts).toBeUndefined();
    expect(m.content_security_policy.extension_pages).toContain("script-src 'self'");
    expect(m.content_security_policy.extension_pages).not.toMatch(/unsafe-(eval|inline)/);
  });
  it("no third-party branding or real personal data in source", () => {
    for (const f of SRC) {
      const text = readFileSync(f, "utf8");
      expect(text, f).not.toMatch(/rezifi/i);
      expect(text, f).not.toMatch(/@(gmail|yahoo|outlook|hotmail)\.com/i);
    }
  });
  it("tests use only synthetic people", () => {
    const helpers = readFileSync(join(ROOT, "tests", "helpers.ts"), "utf8");
    expect(helpers).toContain("asha@example.test");
  });
});
