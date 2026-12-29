// Gap 1: the Fill screen asks the backend (POST /v1/answers) for free-text answers when online; sensitive never sent.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { App } from "../src/sidepanel/App";
import { answerQuestions, applyAnswers, applyEdit, createAppStore, rowsOf, type Send } from "../src/sidepanel/store";
import { BackgroundRouter } from "../src/background/router";
import { SettingsStore } from "../src/background/settings";
import { ApiError, OfflineError, type ApiClient } from "../src/core/ApiClient";
import { ApprovalService } from "../src/core/ApprovalService";
import { ApplicationTracker } from "../src/core/ApplicationTracker";
import { DuplicateApplicationDetector } from "../src/core/DuplicateApplicationDetector";
import { JsHmacSigner, randomBytes } from "../src/core/crypto";
import { MemoryStore } from "../src/core/storage";
import type { HealthMonitor } from "../src/background/health";
import type { TabBridge } from "../src/background/tabs";
import type { AnswersResponse, PanelRequest } from "../src/shared/messages";
import type { Mapping } from "../src/shared/types";
import { field } from "./helpers";

afterEach(cleanup);

const F = [
  field({ field_id: "fn", label: "First name", required: true }),
  field({ field_id: "why", label: "Why do you want to join Example Corp?", html_type: "textarea", maxlength: 40 }),
  field({ field_id: "role", label: "Why this role?", html_type: "text" }),
  field({ field_id: "about", label: "Tell us about yourself", html_type: "textarea" }),
  field({ field_id: "extra", label: "Anything else?", html_type: "textarea" }),
  field({ field_id: "odd", label: "Describe a hard bug you fixed", html_type: "textarea" }),
  field({ field_id: "odd-text", label: "Favourite tool", html_type: "text" }),
  field({ field_id: "spons", label: "Explain your visa sponsorship needs", html_type: "textarea" }),
  field({ field_id: "mine", label: "Why us (already written)?", html_type: "textarea" }),
  field({ field_id: "heard", label: "How did you hear about us?", html_type: "select", options: ["LinkedIn", "Referral"] }),
];
const m = (field_id: string, key: Mapping["key"], value: Mapping["value"] = null, source: Mapping["source"] = "none"): Mapping =>
  ({ field_id, key, value, source, confidence: value === null ? 0 : 1, needs_review: value === null, reason: value === null ? "free-text answer" : "" });
const M: Mapping[] = [
  m("fn", "first_name", "Asha", "profile"), m("why", "why_company"), m("role", "why_role"), m("about", "about_you"), m("extra", "additional_info"),
  m("odd", "unknown"), m("odd-text", "unknown"), m("spons", "requires_sponsorship"), m("mine", "why_company", "Because I like it", "explicit"), m("heard", "how_did_you_hear"),
];

describe("answer helpers", () => {
  it("asks only for empty free-text keys and unknown textareas, never sensitive or already answered ones", () => {
    const q = answerQuestions(F, M);
    expect(q.map((x) => x.field_id)).toEqual(["why", "role", "about", "extra", "odd"]);
    expect(q[0]).toEqual({ field_id: "why", label: "Why do you want to join Example Corp?", maxlength: 40, key: "why_company" });
  });
  it("merges answers as AI drafts that always need review, cut to maxlength, without touching other rows", () => {
    const out = applyAnswers(M, F, [
      { field_id: "why", text: "I like building reliable robots and APIs here.", confidence: 0.7, needs_review: true, grounding: ["skills"] },
      { field_id: "about", text: "", confidence: 0, needs_review: true, grounding: [] },
      { field_id: "mine", text: "overwrite?", confidence: 0.9, needs_review: false, grounding: [] },
      { field_id: "fn", text: "Bob", confidence: 0.9, needs_review: false, grounding: [] },
    ]);
    const why = out.find((x) => x.field_id === "why")!;
    expect(why).toMatchObject({ source: "llm", confidence: 0.7, needs_review: true });
    expect(why.value).toBe("I like building reliable robots and APIs here.".slice(0, 40));
    expect(why.reason).toMatch(/AI draft/);
    expect(out.find((x) => x.field_id === "about")).toMatchObject({ value: null, needs_review: true, reason: expect.stringMatching(/write it yourself/) });
    expect(out.find((x) => x.field_id === "mine")!.value).toBe("Because I like it");
    expect(out.find((x) => x.field_id === "fn")!.value).toBe("Asha");
    // still editable: the person's edit becomes their explicit answer
    expect(applyEdit(out, "why", "My own words").find((x) => x.field_id === "why")).toMatchObject({ value: "My own words", source: "explicit", needs_review: false });
  });
});

function fakeSend(handlers: Partial<Record<PanelRequest["type"], unknown>>) {
  const calls: PanelRequest[] = [];
  const send: Send = async (req) => {
    calls.push(req);
    const h = handlers[req.type];
    return { ok: true, data: typeof h === "function" ? (h as (r: PanelRequest) => unknown)(req) : h };
  };
  return { send, calls };
}
const DETECT = { detect: { platform: "greenhouse", isJobPage: true, isApplicationForm: true, job: { title: "Engineer", company: "Example Corp", location: "", description: "", url: "https://x.test" } }, match: null, jobId: "job-1" };
const ANSWERS: AnswersResponse = { offline: false, answers: [{ field_id: "why", text: "Reliable systems at Example Corp.", confidence: 0.7, needs_review: true, grounding: ["summary"] }] };

describe("store: answers after mapping", () => {
  it("online (backend mapping): requests answers with the job id and shows them for review", async () => {
    const { send, calls } = fakeSend({ detect: DETECT, map: { fields: F, mappings: M, mode: "backend", templateHit: false }, answers: ANSWERS });
    const store = createAppStore(send);
    await store.getState().detectJob();
    await store.getState().mapFields();
    const req = calls.find((c) => c.type === "answers") as Extract<PanelRequest, { type: "answers" }>;
    expect(req.jobId).toBe("job-1");
    expect(req.questions.map((q) => q.field_id)).toEqual(["why", "role", "about", "extra", "odd"]);
    expect(req.questions.some((q) => q.key === "requires_sponsorship")).toBe(false);
    const row = rowsOf(store.getState().fields, store.getState().mappings).find((r) => r.field.field_id === "why")!;
    expect(row.mapping).toMatchObject({ value: "Reliable systems at Example Corp.", source: "llm", needs_review: true });
    expect(row.status).toBe("review");
    expect(store.getState().notice).toMatch(/1 answer/);
  });
  it("offline mapping never asks the backend; free text stays empty and flagged", async () => {
    const { send, calls } = fakeSend({ map: { fields: F, mappings: M, mode: "offline", templateHit: false }, answers: ANSWERS });
    const store = createAppStore(send);
    await store.getState().mapFields();
    expect(calls.some((c) => c.type === "answers")).toBe(false);
    expect(store.getState().mappings.find((x) => x.field_id === "why")).toMatchObject({ value: null, needs_review: true });
  });
  it("the background reporting offline leaves the rows as they were", async () => {
    const { send } = fakeSend({ map: { fields: F, mappings: M, mode: "backend", templateHit: false }, answers: { offline: true, answers: [] } });
    const store = createAppStore(send);
    await store.getState().mapFields();
    expect(store.getState().mappings).toEqual(M);
  });
});

describe("Fill screen shows drafted answers", () => {
  it("AI badge, confidence, review hint and an Edit button; Draft answers button re-asks", async () => {
    const { send, calls } = fakeSend({ health: { online: true, checkedAt: 1 }, "settings.get": null, "profile.get": null, map: { fields: F, mappings: M, mode: "backend", templateHit: false }, answers: ANSWERS });
    const store = createAppStore(send);
    render(<App store={store} />);
    act(() => store.getState().setScreen("fill"));
    await act(async () => { fireEvent.click(screen.getByText("Map fields")); });
    const row = await screen.findByTestId("row-why");
    expect(row.dataset.status).toBe("review");
    expect(within(row).getByText("AI")).toBeTruthy();
    expect(within(row).getByText("70%")).toBeTruthy();
    expect(within(row).getByText(/Reliable systems/)).toBeTruthy();
    expect(within(row).getByText(/Check this: AI draft/)).toBeTruthy();
    fireEvent.click(within(row).getByText("Edit"));
    fireEvent.change(within(row).getByLabelText(/Value for/), { target: { value: "Edited by me" } });
    fireEvent.click(within(row).getByText("Save"));
    expect(store.getState().mappings.find((x) => x.field_id === "why")).toMatchObject({ value: "Edited by me", source: "explicit" });
    const before = calls.filter((c) => c.type === "answers").length;
    await act(async () => { fireEvent.click(screen.getByText("Draft answers")); });
    expect(calls.filter((c) => c.type === "answers").length).toBe(before + 1);
    // the edited row is no longer asked for
    const last = calls.filter((c) => c.type === "answers").pop() as Extract<PanelRequest, { type: "answers" }>;
    expect(last.questions.map((q) => q.field_id)).not.toContain("why");
  });
});

// ---- background: the request that leaves the extension ----
function router(answers: ApiClient["answers"]) {
  const offline = async () => { throw new OfflineError(); };
  const api = { answers, mapForm: offline, createJob: offline, match: offline, createApplication: offline, patchApplication: offline, listApplications: offline } as unknown as ApiClient;
  const local = new MemoryStore();
  const session = new MemoryStore();
  return new BackgroundRouter({
    api, settings: new SettingsStore(local, session), approvals: new ApprovalService(new JsHmacSigner(randomBytes(32)), session),
    duplicates: new DuplicateApplicationDetector(local), tracker: new ApplicationTracker(api, local),
    tabs: {} as TabBridge, health: {} as HealthMonitor,
  });
}

describe("BackgroundRouter answers", () => {
  const questions = [
    { field_id: "why", label: "Why Example Corp?", maxlength: 500, key: "why_company" as const },
    { field_id: "g", label: "Gender", maxlength: null, key: "gender" as const },
    { field_id: "x", label: "Please describe any disability we should know about", maxlength: null, key: "unknown" as const },
  ];
  it("sends only non-sensitive questions (by key and by label) with the job id; drops answers it did not ask for", async () => {
    const answers = vi.fn(async () => ({ answers: [{ field_id: "why", text: "t", confidence: 0.7, needs_review: true, grounding: [] }, { field_id: "g", text: "Female", confidence: 1, needs_review: false, grounding: [] }] }));
    const r = await router(answers as unknown as ApiClient["answers"]).handlePanel({ type: "answers", jobId: "j1", questions });
    expect(answers).toHaveBeenCalledWith([{ field_id: "why", label: "Why Example Corp?", maxlength: 500 }], "j1");
    expect(r).toEqual({ ok: true, data: { offline: false, answers: [{ field_id: "why", text: "t", confidence: 0.7, needs_review: true, grounding: [] }] } });
  });
  it("offline or signed out -> {offline: true}, nothing thrown; nothing to ask -> no call", async () => {
    expect(await router(async () => { throw new OfflineError(); }).handlePanel({ type: "answers", jobId: null, questions })).toEqual({ ok: true, data: { offline: true, answers: [] } });
    expect(await router(async () => { throw new ApiError(401, "no"); }).handlePanel({ type: "answers", jobId: null, questions })).toEqual({ ok: true, data: { offline: true, answers: [] } });
    const never = vi.fn();
    expect(await router(never as unknown as ApiClient["answers"]).handlePanel({ type: "answers", jobId: null, questions: [questions[1]] })).toEqual({ ok: true, data: { offline: false, answers: [] } });
    expect(never).not.toHaveBeenCalled();
    expect(await router(async () => { throw new ApiError(500, "boom"); }).handlePanel({ type: "answers", jobId: null, questions })).toMatchObject({ ok: false });
  });
});
