import { describe, expect, it, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { App } from "../src/sidepanel/App";
import { FieldRow, display, parseEdit } from "../src/sidepanel/components/FieldRow";
import { createAppStore, rowsOf, type Send } from "../src/sidepanel/store";
import type { PanelRequest, ReviewState } from "../src/shared/messages";
import type { Mapping } from "../src/shared/types";
import { field } from "./helpers";

afterEach(cleanup);

const F = [field({ field_id: "a", label: "First name", required: true }), field({ field_id: "e", label: "Email", required: true }), field({ field_id: "w", label: "Why us?", html_type: "textarea" }), field({ field_id: "np", label: "Notice", html_type: "select", options: ["Immediate", "1 month"] })];
const M: Mapping[] = [
  { field_id: "a", key: "first_name", value: "Asha", source: "profile", confidence: 1, needs_review: false, reason: "" },
  { field_id: "e", key: "email", value: null, source: "none", confidence: 0, needs_review: true, reason: "" },
  { field_id: "w", key: "why_company", value: null, source: "none", confidence: 0, needs_review: true, reason: "free-text answer" },
  { field_id: "np", key: "notice_period_days", value: "1 month", source: "profile", confidence: 0.85, needs_review: false, reason: "" },
];
const okReview: ReviewState = { captcha: false, duplicate: false, validation: { ok: true, issues: [] }, fingerprint: "fp" };
const SETTINGS = { backendUrl: "http://localhost:8000", killSwitch: false, signedInAs: null };

function makeStore(over: Partial<Record<PanelRequest["type"], unknown>> = {}) {
  const calls: PanelRequest[] = [];
  const handlers: Partial<Record<PanelRequest["type"], unknown>> = {
    health: { online: true, checkedAt: 1 }, "settings.get": SETTINGS, "profile.get": null, applications: [],
    detect: { detect: { platform: "greenhouse", isJobPage: true, isApplicationForm: true, job: { title: "Backend Engineer", company: "Example Corp", location: "Pune", description: "", url: "https://x.test" } }, match: { score: 72, matched: ["Python"], missing: ["Go"] }, jobId: "j1" },
    map: { fields: F, mappings: M, mode: "offline", templateHit: false }, review: okReview,
    approveAndSubmit: { submitted: true, verified: true, reason: "ok" }, ...over,
  };
  const send: Send = async (req) => { calls.push(req); return { ok: true, data: handlers[req.type] }; };
  return { store: createAppStore(send), calls };
}

describe("FieldRow", () => {
  const rows = rowsOf(F, M);
  it("shows value, source badge, confidence and status colours", () => {
    render(<ul><FieldRow row={rows[0]} onEdit={() => undefined} /><FieldRow row={rows[1]} onEdit={() => undefined} /><FieldRow row={rows[2]} onEdit={() => undefined} /></ul>);
    expect(screen.getByTestId("row-a")).toHaveProperty("dataset.status", "ok");
    expect(within(screen.getByTestId("row-a")).getByText("Profile")).toBeTruthy();
    expect(within(screen.getByTestId("row-a")).getByText("100%")).toBeTruthy();
    expect(screen.getByTestId("row-e").className).toContain("row-missing");
    expect(within(screen.getByTestId("row-e")).getByText("Required: add a value.")).toBeTruthy();
    expect(screen.getByTestId("row-w").className).toContain("row-review");
  });
  it("edits in place", () => {
    let edited: unknown;
    render(<ul><FieldRow row={rows[1]} onEdit={(v) => { edited = v; }} /></ul>);
    fireEvent.click(screen.getByText("Edit"));
    fireEvent.change(screen.getByLabelText("Value for Email"), { target: { value: "asha@example.test" } });
    fireEvent.click(screen.getByText("Save"));
    expect(edited).toBe("asha@example.test");
  });
  it("edits a choice with a select of the field's options", () => {
    let edited: unknown;
    render(<ul><FieldRow row={rows[3]} onEdit={(v) => { edited = v; }} /></ul>);
    fireEvent.click(screen.getByText("Edit"));
    fireEvent.change(screen.getByLabelText("Value for Notice"), { target: { value: "Immediate" } });
    fireEvent.click(screen.getByText("Save"));
    expect(edited).toBe("Immediate");
  });
  it("display / parseEdit", () => {
    expect(display(["a", "b"])).toBe("a; b");
    expect(display(true)).toBe("Yes");
    expect(display(null)).toBe("");
    const box = rowsOf([field({ field_id: "x", label: "Agree", html_type: "checkbox" })], [])[0];
    expect(parseEdit(box, "yes")).toBe(true);
    expect(parseEdit(box, "  ")).toBeNull();
    const group = rowsOf([field({ field_id: "y", label: "Skills", html_type: "checkbox", options: ["A", "B"] })], [])[0];
    expect(parseEdit(group, "A; B")).toEqual(["A", "B"]);
  });
});

describe("App screens", () => {
  it("Job screen shows the detected job and match score", async () => {
    const { store } = makeStore();
    render(<App store={store} />);
    await waitFor(() => expect(screen.getByTestId("health").textContent).toBe("Backend online"));
    fireEvent.click(screen.getByText("Read this page"));
    await screen.findByTestId("job-card");
    expect(screen.getByText("Backend Engineer")).toBeTruthy();
    expect(screen.getByTestId("match").textContent).toContain("72");
  });
  it("Fill screen lists fields with counts and offline notice", async () => {
    const { store } = makeStore();
    render(<App store={store} />);
    act(() => store.getState().setScreen("fill"));
    fireEvent.click(screen.getByText("Map fields"));
    await screen.findByTestId("fill-summary");
    expect(screen.getByTestId("fill-summary").textContent).toContain("1 required empty");
    expect(screen.getByText(/rules-only mapping/)).toBeTruthy();
    expect(screen.getAllByRole("listitem").length).toBeGreaterThanOrEqual(4);
  });
  it("Review: approve is disabled while a required field is empty, enabled after editing", async () => {
    const { store, calls } = makeStore();
    await act(async () => { await store.getState().mapFields(); await store.getState().loadReview(); store.getState().setScreen("review"); });
    render(<App store={store} />);
    const approve = screen.getByRole("button", { name: "Approve & submit this application" }) as HTMLButtonElement;
    expect(approve.disabled).toBe(true);
    expect(screen.getByLabelText("Why approval is blocked").textContent).toContain("required");
    act(() => store.getState().editValue("e", "asha@example.test"));
    await act(async () => { await store.getState().loadReview(); });
    await waitFor(() => expect((screen.getByRole("button", { name: "Approve & submit this application" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Approve & submit this application" }));
    await screen.findByTestId("submit-result");
    expect(screen.getByTestId("submit-result").textContent).toBe("Submitted and confirmed.");
    expect(calls.filter((c) => c.type === "approveAndSubmit")).toHaveLength(1);
  });
  it("Review: CAPTCHA keeps approve disabled", async () => {
    const { store } = makeStore({ review: { ...okReview, captcha: true } });
    await act(async () => { await store.getState().mapFields(); store.getState().editValue("e", "asha@example.test"); await store.getState().loadReview(); store.getState().setScreen("review"); });
    render(<App store={store} />);
    expect(screen.getByRole("alert").textContent).toContain("CAPTCHA");
    expect((screen.getByRole("button", { name: "Approve & submit this application" }) as HTMLButtonElement).disabled).toBe(true);
  });
  it("Review: duplicate warning needs a second explicit click", async () => {
    const { store, calls } = makeStore({ review: { ...okReview, duplicate: true } });
    await act(async () => { await store.getState().mapFields(); store.getState().editValue("e", "asha@example.test"); await store.getState().loadReview(); store.getState().setScreen("review"); });
    render(<App store={store} />);
    const approve = () => screen.getByRole("button", { name: "Approve & submit this application" }) as HTMLButtonElement;
    expect(approve().disabled).toBe(true);
    fireEvent.click(screen.getByText("I know — allow applying again"));
    await waitFor(() => expect(approve().disabled).toBe(false));
    fireEvent.click(approve());
    await screen.findByTestId("submit-result");
    expect(calls.find((c) => c.type === "approveAndSubmit")).toMatchObject({ overrideDuplicate: true });
  });
  it("Tracker lists applications", async () => {
    const { store } = makeStore({ applications: [{ id: "1", job_url: "https://x.test/1", company: "Example Corp", title: "Engineer", platform: "lever", form_fingerprint: "fp", status: "submitted", approved_at: "2026-01-02T00:00:00Z" }] });
    act(() => store.getState().setScreen("tracker"));
    render(<App store={store} />);
    const row = await screen.findByTestId("application-row");
    expect(row.textContent).toContain("submitted");
  });
  it("Settings saves the backend URL, imports a profile and toggles the kill switch", async () => {
    const { store, calls } = makeStore({ "settings.set": { ...SETTINGS, backendUrl: "https://api.example.test" }, "profile.import": { full_name: "Asha Verma", email: "asha@example.test" } });
    act(() => store.getState().setScreen("settings"));
    render(<App store={store} />);
    await waitFor(() => expect((screen.getByLabelText("Backend URL") as HTMLInputElement).value).toBe("http://localhost:8000"));
    fireEvent.change(screen.getByLabelText("Backend URL"), { target: { value: "https://api.example.test" } });
    fireEvent.click(screen.getAllByText("Save")[0]);
    await waitFor(() => expect(calls.some((c) => c.type === "settings.set")).toBe(true));
    fireEvent.change(screen.getByLabelText("Profile JSON"), { target: { value: JSON.stringify({ full_name: "Asha Verma", email: "asha@example.test" }) } });
    fireEvent.click(screen.getByText("Import profile"));
    await waitFor(() => expect(calls.some((c) => c.type === "profile.import")).toBe(true));
    fireEvent.click(screen.getByLabelText(/Kill switch/));
    await waitFor(() => expect(calls.filter((c) => c.type === "settings.set").some((c) => (c as { settings: { killSwitch?: boolean } }).settings.killSwitch === true)).toBe(true));
  });
  it("errors are shown in an alert", async () => {
    const send: Send = async (req) => (req.type === "detect" ? { ok: false, error: "ApplyForge can't read this tab" } : { ok: true, data: req.type === "settings.get" ? SETTINGS : null });
    render(<App store={createAppStore(send)} />);
    fireEvent.click(screen.getByText("Read this page"));
    expect((await screen.findByRole("alert")).textContent).toContain("can't read this tab");
  });
});
