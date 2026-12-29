import { describe, expect, it, vi, beforeEach } from "vitest";
import { SubmitGuard, type SubmitGuardDeps } from "../src/core/SubmitGuard";
import { ApprovalService } from "../src/core/ApprovalService";
import { JsHmacSigner, randomBytes } from "../src/core/crypto";
import { MemoryStore } from "../src/core/storage";
import { GenericAdapter } from "../src/adapters/generic";
import { setBody } from "./helpers";

let approvals: ApprovalService;
let snap: { fingerprint: string; valuesHash: string; jobUrl: string };
let clicks: number;

function form(extra = "") {
  setBody(`<form id="f"><label for="n">Name</label><input id="n" value="Asha"><button type="submit" id="go">Submit application</button></form>${extra}`);
  clicks = 0;
  document.getElementById("f")!.addEventListener("submit", (e) => { e.preventDefault(); clicks += 1; document.body.insertAdjacentHTML("beforeend", "<h1>Thank you for applying!</h1>"); });
}

function guard(over: Partial<SubmitGuardDeps> = {}) {
  return new SubmitGuard({
    doc: document, adapter: () => new GenericAdapter(), snapshot: () => snap, verifier: approvals,
    duplicates: { isDuplicate: async () => false }, killSwitch: { isOn: async () => false },
    confirmTimeoutMs: 200, pollMs: 20, ...over,
  });
}
const token = (ovr = false) => approvals.issueSync("app-1", snap.fingerprint, snap.valuesHash, ovr);

beforeEach(() => {
  approvals = new ApprovalService(new JsHmacSigner(randomBytes(32)), new MemoryStore());
  snap = { fingerprint: "fp", valuesHash: "vh", jobUrl: "https://careers.example.test/job/1" };
  form();
});

describe("SubmitGuard", () => {
  it("submits once with a valid token and verifies the confirmation", async () => {
    const onSubmitted = vi.fn();
    const r = await guard({ onSubmitted }).submit(token());
    expect(r).toEqual({ submitted: true, verified: true, reason: "submitted and confirmed by the page" });
    expect(clicks).toBe(1);
    expect(onSubmitted).toHaveBeenCalledWith({ jobUrl: snap.jobUrl, verified: true, applicationId: "app-1" });
  });
  it("refuses without a token", async () => {
    expect(await guard().submit("")).toMatchObject({ submitted: false, reason: expect.stringContaining("no approval token") });
    expect(clicks).toBe(0);
  });
  it("refuses a forged token", async () => {
    expect((await guard().submit("abc.def")).submitted).toBe(false);
    expect(clicks).toBe(0);
  });
  it("refuses when a CAPTCHA is present, without burning the token", async () => {
    form(`<div class="g-recaptcha"></div>`);
    const t = token();
    expect(await guard().submit(t)).toMatchObject({ submitted: false, reason: expect.stringContaining("CAPTCHA") });
    form();
    expect((await guard().submit(t)).submitted).toBe(true);
  });
  it("refuses when the form fingerprint changed", async () => {
    const t = token();
    snap = { ...snap, fingerprint: "fp-changed" };
    expect(await guard().submit(t)).toMatchObject({ submitted: false, reason: expect.stringContaining("form changed") });
  });
  it("refuses when the answers changed after approval", async () => {
    const t = token();
    snap = { ...snap, valuesHash: "vh-changed" };
    expect((await guard().submit(t)).submitted).toBe(false);
  });
  it("refuses a duplicate unless the approval carried an override", async () => {
    const duplicates = { isDuplicate: async () => true };
    expect(await guard({ duplicates }).submit(token())).toMatchObject({ submitted: false, reason: expect.stringContaining("duplicate") });
    expect((await guard({ duplicates }).submit(token(true))).submitted).toBe(true);
  });
  it("refuses when the kill switch is on", async () => {
    expect(await guard({ killSwitch: { isOn: async () => true } }).submit(token())).toMatchObject({ submitted: false, reason: expect.stringContaining("kill switch") });
    expect(clicks).toBe(0);
  });
  it("refuses an expired token", async () => {
    let now = 0;
    approvals = new ApprovalService(new JsHmacSigner(randomBytes(32)), new MemoryStore(), { now: () => now });
    const t = token();
    now = 5 * 60_000 + 1;
    expect(await guard().submit(t)).toMatchObject({ submitted: false, reason: expect.stringContaining("expired") });
  });
  it("a token is single use: a second submit is refused", async () => {
    const t = token();
    expect((await guard().submit(t)).submitted).toBe(true);
    expect(await guard().submit(t)).toMatchObject({ submitted: false, reason: expect.stringContaining("already used") });
    expect(clicks).toBe(1);
  });
  it("refuses when there is no submit button or it is disabled", async () => {
    setBody(`<form><input aria-label="Name"></form>`);
    expect(await guard().submit(token())).toMatchObject({ submitted: false, reason: expect.stringContaining("no submit button") });
    form();
    (document.getElementById("go") as HTMLButtonElement).disabled = true;
    expect((await guard().submit(token())).submitted).toBe(false);
  });
  it("refuses if the page changes between verify and click", async () => {
    let calls = 0;
    const t = token();
    const r = await guard({ snapshot: () => (++calls > 1 ? { ...snap, valuesHash: "other" } : snap) }).submit(t);
    expect(r).toMatchObject({ submitted: false, reason: expect.stringContaining("changed while checking") });
  });
  it("reports unverified when no confirmation appears and never retries", async () => {
    setBody(`<form id="f"><input aria-label="Name"><button type="submit">Submit</button></form>`);
    let n = 0;
    document.getElementById("f")!.addEventListener("submit", (e) => { e.preventDefault(); n += 1; });
    const r = await guard().submit(token());
    expect(r).toMatchObject({ submitted: true, verified: false });
    expect(n).toBe(1);
  });
  it("a recording failure after the click is not a re-submit", async () => {
    const r = await guard({ onSubmitted: () => { throw new Error("db down"); } }).submit(token());
    expect(r.submitted).toBe(true);
    expect(clicks).toBe(1);
  });
  it("rejects a concurrent second submit while one is in flight", async () => {
    const g = guard();
    const [a, b] = await Promise.all([g.submit(token()), g.submit(token())]);
    expect([a.submitted, b.submitted].filter(Boolean)).toHaveLength(1);
    expect(clicks).toBe(1);
  });
});
