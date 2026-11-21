import { describe, expect, it, vi } from "vitest";
import { api, ApiError, RateLimitError, SignedOutError, StaleError, setSignedOutHandler } from "./api.ts";
import { fromForm, toForm } from "./profileForm.ts";
import { parseBoardInput } from "./pages/Jobs.tsx";
import { stripBackupFiles } from "./pages/Settings.tsx";
import type { ResumeProfile } from "@rezume/contracts";

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("api wrapper", () => {
  it("sends the web-app header, same-origin credentials and a JSON body", async () => {
    const f = vi.fn(async () => json(200, { ok: true }));
    await api("/api/me/answers", { method: "POST", body: { a: 1 }, fetchImpl: f as unknown as typeof fetch });
    const [, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.credentials).toBe("same-origin");
    expect(init.headers).toMatchObject({ "x-rezume-client": "web", "content-type": "application/json" });
    expect(init.body).toBe('{"a":1}');
  });

  it("maps 401 / 409 stale / 429 / other to typed errors, and tells the app about sign-out", async () => {
    const signedOut = vi.fn();
    setSignedOutHandler(signedOut);
    const call = (status: number, body: unknown) => api("/x", { fetchImpl: (async () => json(status, body)) as unknown as typeof fetch });
    await expect(call(401, { error: "signed_out", message: "You're signed out." })).rejects.toBeInstanceOf(SignedOutError);
    expect(signedOut).toHaveBeenCalledOnce();
    const stale = await call(409, { error: "stale", message: "Changed", currentVersion: 4 }).catch((e) => e);
    expect(stale).toBeInstanceOf(StaleError);
    expect((stale as StaleError).currentVersion).toBe(4);
    await expect(call(429, { error: "rate_limited", message: "Slow down" })).rejects.toBeInstanceOf(RateLimitError);
    const other = await call(500, "not json-object").catch((e) => e) as ApiError;
    expect(other).toBeInstanceOf(ApiError);
    expect(other.status).toBe(500);
  });

  it("falls back to HTTP <status> when the error body isn't JSON", async () => {
    const err = await api("/x", { fetchImpl: (async () => new Response("<html>", { status: 502 })) as unknown as typeof fetch }).catch((e) => e) as ApiError;
    expect(err.code).toBe("HTTP 502");
  });

  it("retries a GET once after a network error, never a POST", async () => {
    let n = 0;
    const flaky = (async () => { n += 1; if (n === 1) throw new TypeError("Failed to fetch"); return json(200, { ok: 1 }); }) as unknown as typeof fetch;
    await expect(api("/x", { fetchImpl: flaky })).resolves.toEqual({ ok: 1 });
    expect(n).toBe(2);
    let m = 0;
    const down = (async () => { m += 1; throw new TypeError("Failed to fetch"); }) as unknown as typeof fetch;
    await expect(api("/x", { method: "POST", body: {}, fetchImpl: down })).rejects.toMatchObject({ code: "network" });
    expect(m).toBe(1);
  });
});

const base: ResumeProfile = {
  schemaVersion: 1, id: "p", updatedAt: "2026-01-01", contact: { fullName: "Jordan Avery", email: "jordan@example.test", links: [] },
  headline: "Engineer", summary: { id: "s1", text: "Builds things", sourceType: "import", confidence: "high", sourceFactIds: [] },
  skills: [{ id: "k1", name: "React", sourceType: "import", confidence: "high" }],
  experience: [{ id: "e1", title: "Dev", employer: "Acme", startDate: "2020-01", bullets: [{ id: "b1", text: "Shipped X", sourceType: "import", confidence: "high", sourceFactIds: [] }] }],
  education: [], certifications: [{ id: "c1", name: "Cert", sourceType: "import", confidence: "high" }], projects: [], customSections: [],
};

describe("profile form", () => {
  it("round-trips without changing ids or provenance", () => {
    const back = fromForm(toForm(base), base);
    expect(back.summary).toEqual(base.summary);
    expect(back.skills).toEqual(base.skills);
    expect(back.experience[0].bullets).toEqual(base.experience[0].bullets);
    expect(back.certifications).toEqual(base.certifications);
  });
  it("records typed additions as the user's own facts and drops blank rows", () => {
    const f = toForm(base);
    f.skills = "React, Go,  ,go";
    f.experience[0].bullets = "• Shipped X\n- Led migration\n\n";
    f.experience.push({ id: "e2", title: "", employer: "", location: "", startDate: "", endDate: "", current: false, bullets: "" });
    const out = fromForm(f, base);
    expect(out.skills.map((s) => s.name)).toEqual(["React", "Go"]);
    expect(out.skills[1]).toMatchObject({ sourceType: "user", confidence: "high" });
    expect(out.experience).toHaveLength(1);
    expect(out.experience[0].bullets.map((b) => [b.text, b.sourceType])).toEqual([["Shipped X", "import"], ["Led migration", "user"]]);
  });
  it("a current role has no end date", () => {
    const f = toForm(base);
    f.experience[0].current = true; f.experience[0].endDate = "2024-01";
    expect(fromForm(f, base).experience[0]).toMatchObject({ current: true, endDate: undefined });
  });
});

describe("parseBoardInput", () => {
  it.each([
    ["greenhouse", "https://boards.greenhouse.io/figma/jobs/123", { kind: "greenhouse", slug: "figma" }],
    ["lever", "https://job-boards.greenhouse.io/acme", { kind: "greenhouse", slug: "acme" }],
    ["greenhouse", "https://jobs.lever.co/plaid/abc-123", { kind: "lever", slug: "plaid" }],
    ["greenhouse", "jobs.ashbyhq.com/notion", { kind: "ashby", slug: "notion" }],
    ["ashby", " linear ", { kind: "ashby", slug: "linear" }],
  ] as const)("%s + %j", (kind, input, out) => expect(parseBoardInput(kind, input)).toEqual(out));
});

describe("stripBackupFiles", () => {
  it("removes uploaded file bytes and ATS reports but keeps the rest", () => {
    const backup = { app: "rezume-job-filler", format: 1, data: { "rezume.profile.v1": { id: "p" }, "rezume.library.v1": { schemaVersion: 1, versions: [{ name: "A", file: { dataBase64: "AAAA" }, ats: {}, profile: { id: "x" } }] } } };
    const out = stripBackupFiles(backup) as typeof backup;
    expect(out.data["rezume.library.v1"].versions[0]).toEqual({ name: "A", profile: { id: "x" } });
    expect(out.data["rezume.profile.v1"]).toEqual({ id: "p" });
    expect(stripBackupFiles({ data: {} })).toEqual({ data: {} });
  });
});
