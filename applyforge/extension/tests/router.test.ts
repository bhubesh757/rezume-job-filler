import { describe, expect, it, vi, beforeEach } from "vitest";
import { BackgroundRouter, enforceMappingRules, validateProfile } from "../src/background/router";
import { SettingsStore, validBackendUrl } from "../src/background/settings";
import { ApiError, OfflineError, type ApiClient } from "../src/core/ApiClient";
import { ApprovalService } from "../src/core/ApprovalService";
import { ApplicationTracker } from "../src/core/ApplicationTracker";
import { DuplicateApplicationDetector } from "../src/core/DuplicateApplicationDetector";
import { JsHmacSigner, randomBytes } from "../src/core/crypto";
import { MemoryStore } from "../src/core/storage";
import type { HealthMonitor } from "../src/background/health";
import type { TabBridge } from "../src/background/tabs";
import type { ContentRequest } from "../src/shared/messages";
import type { FieldDescriptor, Mapping } from "../src/shared/types";
import { asha, field } from "./helpers";

const FIELDS: FieldDescriptor[] = [field({ field_id: "first_name", label: "First Name", required: true }), field({ field_id: "g", label: "Gender", html_type: "select", options: ["Female", "Male"] }), field({ field_id: "cv", label: "Resume", html_type: "file" })];
const SNAP = { fingerprint: "fp", valuesHash: "vh", jobUrl: "https://jobs.lever.co/acme/1" };

let sent: ContentRequest[];
let submitReply: { submitted: boolean; verified: boolean; reason: string };
let captcha: boolean;
let validation: { ok: boolean; issues: Array<{ field_id: string; code: string; message: string; severity: "error" | "warning" }> };

function tabs(): TabBridge {
  return {
    activeTab: async () => ({ id: 7, url: SNAP.jobUrl }),
    send: (async (_id: number, msg: ContentRequest) => {
      sent.push(msg);
      switch (msg.type) {
        case "af:detect": return { platform: "lever", isJobPage: true, isApplicationForm: true, job: { title: "Engineer", company: "Acme", location: "", description: "", url: SNAP.jobUrl } };
        case "af:analyze": return FIELDS;
        case "af:snapshot": return SNAP;
        case "af:captcha": return captcha;
        case "af:validate": return validation;
        case "af:fill": return { filled: msg.mappings.filter((m) => m.value !== null).map((m) => m.field_id), skipped: [] };
        case "af:next": return { moved: false, step: 0 };
        case "af:submit": return submitReply;
      }
    }) as TabBridge["send"],
  };
}

function setup(apiOver: Partial<Record<keyof ApiClient, unknown>> = {}) {
  const offline = async () => { throw new OfflineError(); };
  const api = { mapForm: offline, createJob: offline, match: offline, createApplication: offline, patchApplication: offline, listApplications: offline, login: offline, putProfile: offline, getProfile: offline, ready: offline, ...apiOver } as unknown as ApiClient;
  const local = new MemoryStore();
  const session = new MemoryStore();
  const settings = new SettingsStore(local, session);
  const approvals = new ApprovalService(new JsHmacSigner(randomBytes(32)), session);
  const duplicates = new DuplicateApplicationDetector(local);
  const tracker = new ApplicationTracker(api, local);
  const router = new BackgroundRouter({ api, approvals, settings, duplicates, tracker, tabs: tabs(), health: { check: async () => ({ online: false, checkedAt: 1 }) } as unknown as HealthMonitor });
  return { router, settings, approvals, duplicates, tracker, local };
}
const job = { url: SNAP.jobUrl, title: "Engineer", company: "Acme", platform: "lever" };

beforeEach(() => { sent = []; captcha = false; validation = { ok: true, issues: [] }; submitReply = { submitted: true, verified: true, reason: "ok" }; });

describe("BackgroundRouter", () => {
  it("maps offline with the local profile (rules only)", async () => {
    const { router, settings } = setup();
    expect(await router.handlePanel({ type: "map" })).toMatchObject({ ok: false, error: expect.stringContaining("Import your profile") });
    await settings.setProfile(asha());
    const r = await router.handlePanel({ type: "map" });
    expect(r).toMatchObject({ ok: true, data: { mode: "offline", templateHit: false } });
    const maps = (r as { data: { mappings: Mapping[] } }).data.mappings;
    expect(maps.find((m) => m.field_id === "first_name")!.value).toBe("Asha");
    expect(maps.find((m) => m.field_id === "g")!.value).toBeNull();
  });
  it("maps with the backend and re-enforces the sensitive rule", async () => {
    const mapForm = vi.fn(async () => ({ template_hit: true, mappings: [{ field_id: "g", key: "gender", value: "Female", source: "llm", confidence: 0.99, needs_review: false, reason: "guess" }] }));
    const { router } = setup({ mapForm });
    const r = await router.handlePanel({ type: "map" });
    expect(r).toMatchObject({ ok: true, data: { mode: "backend", templateHit: true, mappings: [{ field_id: "g", value: null, needs_review: true, source: "none" }] } });
    expect(mapForm).toHaveBeenCalledWith("lever", SNAP.jobUrl, FIELDS);
  });
  it("says signed out, not offline, when a 401 leaves nothing to fill from", async () => {
    const { router } = setup({ mapForm: async () => { throw new ApiError(401, "no"); } });
    expect(await router.handlePanel({ type: "map" })).toMatchObject({ ok: false, error: expect.stringMatching(/signed out.*Sign in/i) });
  });
  it("falls back to offline mapping on 401", async () => {
    const { router, settings } = setup({ mapForm: async () => { throw new ApiError(401, "no"); } });
    await settings.setProfile(asha());
    expect(await router.handlePanel({ type: "map" })).toMatchObject({ ok: true, data: { mode: "offline" } });
  });
  it("other backend errors are shown", async () => {
    const { router } = setup({ mapForm: async () => { throw new ApiError(500, "boom"); } });
    expect(await router.handlePanel({ type: "map" })).toMatchObject({ ok: false });
  });
  it("fill attaches the saved resume to resume_file fields", async () => {
    const { router, settings } = setup();
    await settings.setResume({ name: "asha.pdf", type: "application/pdf", base64: "eA==" });
    await router.handlePanel({ type: "fill", mappings: [{ field_id: "cv", key: "resume_file", value: null, source: "none", confidence: 0, needs_review: true, reason: "" }] });
    const fillMsg = sent.find((m) => m.type === "af:fill") as Extract<ContentRequest, { type: "af:fill" }>;
    expect(fillMsg.files.cv.name).toBe("asha.pdf");
  });
  it("detect works offline without a match score", async () => {
    const { router } = setup();
    expect(await router.handlePanel({ type: "detect" })).toMatchObject({ ok: true, data: { match: null, jobId: null, detect: { platform: "lever" } } });
  });
  it("detect gets a match score online", async () => {
    const { router } = setup({ createJob: async () => ({ job_id: "j1", job_url_hash: "h", cached: false }), match: async () => ({ score: 81, matched: ["Python"], missing: [] }) });
    expect(await router.handlePanel({ type: "detect" })).toMatchObject({ ok: true, data: { jobId: "j1", match: { score: 81 } } });
  });
  it("approve & submit: issues a token, submits, records, marks duplicate", async () => {
    const { router, duplicates, tracker } = setup();
    const r = await router.handlePanel({ type: "approveAndSubmit", overrideDuplicate: false, job });
    expect(r).toMatchObject({ ok: true, data: { submitted: true, verified: true } });
    const submit = sent.find((m) => m.type === "af:submit") as Extract<ContentRequest, { type: "af:submit" }>;
    expect(submit.token.split(".")).toHaveLength(2);
    expect(await duplicates.isDuplicate(SNAP.jobUrl)).toBe(true);
    expect((await tracker.list())[0].status).toBe("submitted");
  });
  it("the issued token is bound to the snapshot (verifiable by the content script)", async () => {
    const { router, approvals } = setup();
    await router.handlePanel({ type: "approveAndSubmit", overrideDuplicate: false, job });
    const { token } = sent.find((m) => m.type === "af:submit") as Extract<ContentRequest, { type: "af:submit" }>;
    expect((await approvals.verify(token, { fp: SNAP.fingerprint, vh: SNAP.valuesHash })).ok).toBe(true);
    expect((await approvals.verify(token, { fp: "other", vh: SNAP.valuesHash })).ok).toBe(false);
  });
  it("refuses: kill switch, CAPTCHA, validation errors, duplicate without override", async () => {
    let s = setup();
    await s.settings.set({ killSwitch: true });
    expect(await s.router.handlePanel({ type: "approveAndSubmit", overrideDuplicate: false, job })).toMatchObject({ ok: true, data: { submitted: false, reason: expect.stringContaining("kill switch") } });
    s = setup(); captcha = true;
    expect(await s.router.handlePanel({ type: "approveAndSubmit", overrideDuplicate: false, job })).toMatchObject({ data: { submitted: false, reason: expect.stringContaining("CAPTCHA") } });
    s = setup(); captcha = false; validation = { ok: false, issues: [{ field_id: "first_name", code: "required", message: "x", severity: "error" }] };
    expect(await s.router.handlePanel({ type: "approveAndSubmit", overrideDuplicate: false, job })).toMatchObject({ data: { submitted: false, reason: expect.stringContaining("fix 1 issue") } });
    s = setup(); validation = { ok: true, issues: [] };
    await s.duplicates.markSubmitted(SNAP.jobUrl);
    expect(await s.router.handlePanel({ type: "approveAndSubmit", overrideDuplicate: false, job })).toMatchObject({ data: { submitted: false, duplicate: true } });
    expect(sent.some((m) => m.type === "af:submit")).toBe(false);
    expect(await s.router.handlePanel({ type: "approveAndSubmit", overrideDuplicate: true, job })).toMatchObject({ data: { submitted: true } });
  });
  it("backend 409 duplicate blocks the submit", async () => {
    const { router } = setup({ createApplication: async () => { throw new ApiError(409, "duplicate", { detail: "duplicate", existing_id: "a0" }); } });
    expect(await router.handlePanel({ type: "approveAndSubmit", overrideDuplicate: false, job })).toMatchObject({ data: { submitted: false, duplicate: true } });
  });
  it("a refused submit sets the application back to filled", async () => {
    submitReply = { submitted: false, verified: false, reason: "no submit button" };
    const { router, tracker } = setup();
    await router.handlePanel({ type: "approveAndSubmit", overrideDuplicate: false, job });
    expect((await tracker.list())[0].status).toBe("filled");
  });
  it("after a refused submit, the next Approve re-uses the same application (no duplicate warning)", async () => {
    // fake backend with the server's rule: only submitted/unverified rows are duplicates
    const rows = new Map<string, { id: string; status: string; attempt: number }>();
    const createApplication = vi.fn(async (a: { job_url: string; status: string; override_duplicate?: boolean }) => {
      const row = rows.get(a.job_url);
      if (row && ["submitted", "unverified"].includes(row.status) && !a.override_duplicate) throw new ApiError(409, "duplicate", { detail: "duplicate", existing_id: row.id });
      const next = row ? { ...row, status: a.status } : { id: `app-${rows.size + 1}`, status: a.status, attempt: 1 };
      rows.set(a.job_url, next);
      return { ...a, ...next, created_at: "t" };
    });
    const patchApplication = vi.fn(async (id: string, status: string) => {
      const [url, row] = [...rows.entries()].find(([, r]) => r.id === id)!;
      rows.set(url, { ...row, status });
      return { ...row, job_url: url, status, created_at: "t" };
    });
    const { router } = setup({ createApplication, patchApplication });
    submitReply = { submitted: false, verified: false, reason: "a CAPTCHA appeared" };
    expect(await router.handlePanel({ type: "approveAndSubmit", overrideDuplicate: false, job })).toMatchObject({ data: { submitted: false, applicationId: "app-1" } });
    expect(rows.get(SNAP.jobUrl)!.status).toBe("filled");
    submitReply = { submitted: true, verified: true, reason: "ok" };
    const again = await router.handlePanel({ type: "approveAndSubmit", overrideDuplicate: false, job });
    expect(again).toMatchObject({ ok: true, data: { submitted: true, applicationId: "app-1" } });
    expect((again as { data: { duplicate?: boolean } }).data.duplicate).toBeUndefined();
    expect(rows.size).toBe(1);
    expect(rows.get(SNAP.jobUrl)!.status).toBe("submitted");
    // now it IS a duplicate
    expect(await router.handlePanel({ type: "approveAndSubmit", overrideDuplicate: false, job })).toMatchObject({ data: { submitted: false, duplicate: true } });
  });
  it("offline: a refused submit then Approve again keeps one local application", async () => {
    const { router, tracker } = setup();
    submitReply = { submitted: false, verified: false, reason: "token void" };
    await router.handlePanel({ type: "approveAndSubmit", overrideDuplicate: false, job });
    submitReply = { submitted: true, verified: true, reason: "ok" };
    await router.handlePanel({ type: "approveAndSubmit", overrideDuplicate: false, job });
    const list = await tracker.list();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ status: "submitted", pending_sync: true });
  });
  it("answers content script token questions only from our own tab scripts", async () => {
    const { router, approvals, settings } = setup();
    const t = await approvals.issue("a", "fp", "vh");
    await expect(router.handleContent({ type: "af:approval.verify", token: t, expected: { fp: "fp", vh: "vh" } }, { id: "other-ext", tab: { id: 1 } }, "me")).rejects.toThrow();
    await expect(router.handleContent({ type: "af:approval.consume", token: t, expected: { fp: "fp", vh: "vh" } }, { id: "me" }, "me")).rejects.toThrow();
    expect(await router.handleContent({ type: "af:approval.consume", token: t, expected: { fp: "fp", vh: "vh" } }, { id: "me", tab: { id: 1 } }, "me")).toMatchObject({ ok: true });
    expect(await router.handleContent({ type: "af:kill.get" }, { id: "me", tab: { id: 1 } }, "me")).toBe(false);
    await settings.set({ killSwitch: true });
    expect(await router.handleContent({ type: "af:kill.get" }, { id: "me", tab: { id: 1 } }, "me")).toBe(true);
    expect(await router.handleContent({ type: "af:duplicate.check", url: "https://x.test" }, { id: "me", tab: { id: 1 } }, "me")).toBe(false);
  });
  it("settings, login, profile import", async () => {
    const { router, settings } = setup({ login: async () => ({ access_token: "jwt", token_type: "bearer", expires_in: 60 }) });
    expect(await router.handlePanel({ type: "settings.set", settings: { backendUrl: "ftp://x" } })).toMatchObject({ ok: false });
    expect(await router.handlePanel({ type: "settings.set", settings: { backendUrl: "https://api.example.test/" } })).toMatchObject({ ok: true, data: { backendUrl: "https://api.example.test" } });
    expect(await router.handlePanel({ type: "auth.login", email: "asha@example.test", password: "pw" })).toMatchObject({ ok: true, data: { signedInAs: "asha@example.test" } });
    expect(await settings.token()).toBe("jwt");
    await router.handlePanel({ type: "auth.logout" });
    expect(await settings.token()).toBeUndefined();
    expect(await router.handlePanel({ type: "profile.import", profile: asha() })).toMatchObject({ ok: true, data: { full_name: "Asha Verma" } });
    expect(await router.handlePanel({ type: "profile.get" })).toMatchObject({ ok: true, data: { email: "asha@example.test" } });
    expect(await router.handlePanel({ type: "health" })).toMatchObject({ ok: true, data: { online: false } });
    expect(await router.handlePanel({ type: "applications" })).toMatchObject({ ok: true, data: [] });
  });
});

describe("router helpers", () => {
  it("validateProfile keeps known fields and only sensitive explicit answers", () => {
    const p = validateProfile({ ...asha(), explicit_answers: { gender: "Woman", favourite: "x", veteran_status: 3 }, extra: "ignored" });
    expect(p.explicit_answers).toEqual({ gender: "Woman" });
    expect(() => validateProfile([])).toThrow();
    expect(() => validateProfile({ email: "x" })).toThrow();
    expect(validateProfile({ full_name: "A", email: "a@example.test" })).toMatchObject({ skills: [], notice_period_days: null, willing_to_relocate: null });
  });
  it("enforceMappingRules recomputes needs_review", () => {
    const [m] = enforceMappingRules([{ field_id: "x", key: "email", value: "a", source: "profile", confidence: 0.5, needs_review: false, reason: "" }]);
    expect(m.needs_review).toBe(true);
  });
  it("backend URL rules", () => {
    expect(validBackendUrl("http://localhost:8000")).toBe(true);
    expect(validBackendUrl("http://127.0.0.1:8000")).toBe(true);
    expect(validBackendUrl("https://api.example.test")).toBe(true);
    expect(validBackendUrl("http://api.example.test")).toBe(false);
    expect(validBackendUrl("https://user:pw@api.example.test")).toBe(false);
    expect(validBackendUrl("javascript:alert(1)")).toBe(false);
  });
});
