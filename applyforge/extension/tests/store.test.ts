import { describe, expect, it, vi } from "vitest";
import { applyEdit, approveGate, createAppStore, isEmpty, missingRequired, rowsOf, type Send } from "../src/sidepanel/store";
import type { PanelRequest, ReviewState } from "../src/shared/messages";
import type { Mapping } from "../src/shared/types";
import { field } from "./helpers";

const F = [field({ field_id: "a", label: "First name", required: true }), field({ field_id: "b", label: "Why us?", html_type: "textarea" }), field({ field_id: "c", label: "Email", required: true }), field({ field_id: "cv", label: "Resume", html_type: "file", required: true })];
const M: Mapping[] = [
  { field_id: "a", key: "first_name", value: "Asha", source: "profile", confidence: 1, needs_review: false, reason: "" },
  { field_id: "b", key: "why_company", value: null, source: "none", confidence: 0, needs_review: true, reason: "free text" },
  { field_id: "c", key: "email", value: null, source: "none", confidence: 0, needs_review: true, reason: "" },
  { field_id: "cv", key: "resume_file", value: null, source: "none", confidence: 0, needs_review: true, reason: "" },
];
const okReview: ReviewState = { captcha: false, duplicate: false, validation: { ok: true, issues: [] }, fingerprint: "fp" };

describe("store reducers", () => {
  it("isEmpty", () => { expect([null, "", [], "x", false].map(isEmpty)).toEqual([true, true, true, false, false]); });
  it("rowsOf marks missing required (red) and needs_review (yellow)", () => {
    const rows = rowsOf(F, M);
    expect(rows.map((r) => r.status)).toEqual(["ok", "review", "missing", "review"]);
    expect(missingRequired(rows).map((r) => r.field.field_id)).toEqual(["c"]);
  });
  it("unmapped fields get a placeholder mapping", () => {
    expect(rowsOf([field({ field_id: "z", label: "Z" })], [])[0].mapping).toMatchObject({ key: "unknown", needs_review: true });
  });
  it("applyEdit makes the value explicit and clears review", () => {
    const next = applyEdit(M, "c", "asha@example.test");
    expect(next.find((m) => m.field_id === "c")).toMatchObject({ value: "asha@example.test", source: "explicit", confidence: 1, needs_review: false });
    expect(next).not.toBe(M);
    expect(M[2].value).toBeNull();
    expect(applyEdit(M, "a", "").find((m) => m.field_id === "a")).toMatchObject({ value: null, source: "none", needs_review: true });
  });
  it("approveGate blocks on missing required, no review, CAPTCHA, validation, duplicate, kill switch", () => {
    const rows = rowsOf(F, M);
    expect(approveGate(rows, okReview, false, false).reasons).toEqual(["1 required field(s) are empty"]);
    const filled = rowsOf(F, applyEdit(M, "c", "asha@example.test"));
    expect(approveGate(filled, okReview, false, false)).toEqual({ allowed: true, reasons: [] });
    expect(approveGate(filled, null, false, false).allowed).toBe(false);
    expect(approveGate(filled, { ...okReview, captcha: true }, false, false).reasons[0]).toContain("CAPTCHA");
    expect(approveGate(filled, { ...okReview, validation: { ok: false, issues: [{ field_id: "a", code: "x", message: "m", severity: "error" }] } }, false, false).allowed).toBe(false);
    expect(approveGate(filled, { ...okReview, duplicate: true }, false, false).allowed).toBe(false);
    expect(approveGate(filled, { ...okReview, duplicate: true }, true, false).allowed).toBe(true);
    expect(approveGate(filled, okReview, false, true).reasons).toContain("kill switch is on");
  });
});

function fakeSend(handlers: Partial<Record<PanelRequest["type"], unknown>>) {
  const calls: PanelRequest[] = [];
  const send: Send = async (req) => {
    calls.push(req);
    const h = handlers[req.type];
    if (h instanceof Error) return { ok: false, error: h.message };
    return { ok: true, data: typeof h === "function" ? (h as (r: PanelRequest) => unknown)(req) : h };
  };
  return { send, calls };
}

describe("store actions", () => {
  it("maps, edits, fills, reviews, approves", async () => {
    const { send, calls } = fakeSend({
      map: { fields: F, mappings: M, mode: "offline", templateHit: false },
      fill: { filled: ["a"], skipped: [{ field_id: "b", reason: "no value" }] },
      review: okReview,
      approveAndSubmit: { submitted: true, verified: true, reason: "ok" },
    });
    const store = createAppStore(send);
    await store.getState().mapFields();
    expect(store.getState()).toMatchObject({ mode: "offline", fields: F });
    store.getState().editValue("c", "asha@example.test");
    await store.getState().fill();
    expect(store.getState().notice).toBe("Filled 1 field(s); 1 left for you.");
    expect((calls.find((c) => c.type === "fill") as Extract<PanelRequest, { type: "fill" }>).mappings.find((m) => m.field_id === "c")!.value).toBe("asha@example.test");
    await store.getState().loadReview();
    await store.getState().approveAndSubmit();
    expect(store.getState().submitResult).toMatchObject({ submitted: true });
    expect(calls.filter((c) => c.type === "approveAndSubmit")).toHaveLength(1);
  });
  it("approve does nothing (no message) while the gate is closed", async () => {
    const { send, calls } = fakeSend({ map: { fields: F, mappings: M, mode: "backend", templateHit: false }, review: okReview });
    const store = createAppStore(send);
    await store.getState().mapFields();
    await store.getState().loadReview();
    await store.getState().approveAndSubmit();
    expect(calls.some((c) => c.type === "approveAndSubmit")).toBe(false);
    expect(store.getState().error).toContain("required");
  });
  it("duplicate needs confirmDuplicate and then sends the override", async () => {
    const filled = applyEdit(M, "c", "asha@example.test");
    const { send, calls } = fakeSend({ map: { fields: F, mappings: filled, mode: "backend", templateHit: false }, review: { ...okReview, duplicate: true }, approveAndSubmit: { submitted: true, verified: false, reason: "x" } });
    const store = createAppStore(send);
    await store.getState().mapFields();
    await store.getState().loadReview();
    await store.getState().approveAndSubmit();
    expect(calls.some((c) => c.type === "approveAndSubmit")).toBe(false);
    store.getState().confirmDuplicate();
    await store.getState().approveAndSubmit();
    expect(calls.find((c) => c.type === "approveAndSubmit")).toMatchObject({ overrideDuplicate: true });
    expect(store.getState().duplicateConfirmed).toBe(false);
  });
  it("surfaces errors from the background and clears busy", async () => {
    const { send } = fakeSend({ detect: new Error("ApplyForge can't read this tab") });
    const store = createAppStore(send);
    await store.getState().detectJob();
    expect(store.getState()).toMatchObject({ error: "ApplyForge can't read this tab", busy: null });
  });
  it("send throwing is reported", async () => {
    const store = createAppStore(async () => { throw new Error("extension reloaded"); });
    await store.getState().refreshHealth();
    expect(store.getState().error).toBe("extension reloaded");
  });
  it("importProfile rejects invalid JSON locally", async () => {
    const send = vi.fn();
    const store = createAppStore(send as unknown as Send);
    await store.getState().importProfile("{nope");
    expect(store.getState().error).toBe("That is not valid JSON.");
    expect(send).not.toHaveBeenCalled();
  });
  it("next step re-maps after moving", async () => {
    const { send, calls } = fakeSend({ next: { moved: true, step: 1 }, map: { fields: [], mappings: [], mode: "backend", templateHit: false } });
    const store = createAppStore(send);
    await store.getState().nextStep();
    expect(calls.map((c) => c.type)).toEqual(["next", "map"]);
  });
  it("settings, login, logout, resume, applications", async () => {
    const st = { backendUrl: "http://localhost:8000", killSwitch: false, signedInAs: null };
    const { send } = fakeSend({ "settings.get": st, "profile.get": null, "settings.set": { ...st, killSwitch: true }, "auth.login": { ...st, signedInAs: "asha@example.test" }, "auth.logout": st, "resume.set": true, applications: [{ id: "1" }] });
    const store = createAppStore(send);
    await store.getState().loadSettings();
    expect(store.getState().settings).toEqual(st);
    await store.getState().saveSettings({ killSwitch: true });
    expect(store.getState().settings?.killSwitch).toBe(true);
    await store.getState().login("asha@example.test", "pw");
    expect(store.getState().notice).toContain("Signed in");
    await store.getState().logout();
    await store.getState().setResume({ name: "a.pdf", type: "application/pdf", base64: "eA==" });
    expect(store.getState().notice).toContain("a.pdf");
    await store.getState().loadApplications();
    expect(store.getState().applications).toHaveLength(1);
    store.getState().setScreen("tracker");
    expect(store.getState().screen).toBe("tracker");
  });
});
