import { describe, expect, it, beforeEach } from "vitest";
import { createHook } from "../src/test-hook";
import { PageEngine } from "../src/core/PageEngine";
import { createContentHandler } from "../src/content";
import { ApprovalService } from "../src/core/ApprovalService";
import { JsHmacSigner, randomBytes } from "../src/core/crypto";
import { MemoryStore } from "../src/core/storage";
import type { ContentToBackground } from "../src/shared/messages";
import { asha, setBody } from "./helpers";

const GREENHOUSE = `
<div id="grnhse_app"><h1 class="app-title">Backend Engineer</h1><span class="company-name">Example Corp</span><span class="location">Bengaluru</span>
<form id="application_form">
  <label for="first_name">First Name *</label><input id="first_name" name="job_application[first_name]" required>
  <label for="last_name">Last Name *</label><input id="last_name" name="job_application[last_name]" required>
  <label for="email">Email *</label><input id="email" type="email" required>
  <label for="phone">Phone</label><input id="phone" type="tel">
  <label for="np">Notice Period</label><select id="np"><option value="">Select</option><option>Immediate</option><option>1 month</option><option>3 months</option></select>
  <fieldset><legend>Are you legally authorized to work in India?</legend><label><input type="radio" name="auth" value="1">Yes</label><label><input type="radio" name="auth" value="0">No</label></fieldset>
  <label for="gender">Gender</label><select id="gender"><option value="">Select</option><option>Female</option><option>Male</option><option>Decline</option></select>
  <label for="why">Why do you want to work at Example Corp?</label><textarea id="why"></textarea>
  <button type="submit">Submit Application</button>
</form></div>`;

function wireSubmit() {
  document.getElementById("application_form")!.addEventListener("submit", (e) => { e.preventDefault(); document.body.insertAdjacentHTML("beforeend", "<h2>Thank you for applying!</h2>"); });
}

function fillRequired() {
  for (const [id, v] of [["first_name", "Asha"], ["last_name", "Verma"], ["email", "asha@example.test"]]) (document.getElementById(id) as HTMLInputElement).value = v;
}

beforeEach(() => { setBody(GREENHOUSE); wireSubmit(); });

describe("window.ApplyForge test hook", () => {
  it("is installed on import", () => { expect(window.ApplyForge?.version).toBe("0.1.0"); });
  it("detect -> analyze -> mapLocal -> fill -> validate -> approve -> submit", async () => {
    const af = createHook(document, { confirmTimeoutMs: 300 });
    const d = af.detect();
    expect(d).toMatchObject({ platform: "greenhouse", isJobPage: true, isApplicationForm: true, job: { title: "Backend Engineer", company: "Example Corp", location: "Bengaluru" } });
    const fields = af.analyze();
    expect(fields.map((f) => f.field_id)).toEqual(["first_name", "last_name", "email", "phone", "np", "gender", "why", "auth"]);
    const mappings = af.mapLocal(fields, asha());
    const byId = Object.fromEntries(mappings.map((m) => [m.field_id, m]));
    expect(byId.first_name).toMatchObject({ value: "Asha", key: "first_name" });
    expect(byId.np.value).toBe("1 month");
    expect(byId.auth).toMatchObject({ key: "work_authorization", value: "Yes", source: "explicit" });
    expect(byId.gender).toMatchObject({ value: null, needs_review: true });
    expect(byId.why).toMatchObject({ value: null, needs_review: true });
    const fill = await af.fill(mappings);
    expect(fill.filled).toEqual(["first_name", "last_name", "email", "phone", "np", "auth"]);
    expect(fill.skipped.map((s) => s.field_id)).toEqual(["gender", "why"]);
    expect(af.validate()).toEqual({ ok: true, issues: [] });
    const token = af.approve();
    expect(typeof token).toBe("string");
    expect(await af.submit(token)).toEqual({ submitted: true, verified: true, reason: "submitted and confirmed by the page" });
  });
  it("submit refuses without a token, with a CAPTCHA, and after the form changed", async () => {
    const af = createHook(document, { confirmTimeoutMs: 100 });
    expect((await af.submit("")).submitted).toBe(false);
    const t1 = af.approve();
    document.body.insertAdjacentHTML("beforeend", `<iframe src="https://www.example.test/recaptcha/captcha?k=1"></iframe>`);
    expect(await af.submit(t1)).toMatchObject({ submitted: false, reason: expect.stringContaining("CAPTCHA") });
    document.querySelector("iframe")!.remove();
    document.getElementById("application_form")!.insertAdjacentHTML("afterbegin", `<label for="extra">Extra question</label><input id="extra">`);
    expect(await af.submit(t1)).toMatchObject({ submitted: false, reason: expect.stringContaining("fingerprint") });
  });
  it("a changed answer after approval invalidates the token", async () => {
    const af = createHook(document, { confirmTimeoutMs: 100 });
    const t = af.approve();
    (document.getElementById("first_name") as HTMLInputElement).value = "Someone else";
    expect((await af.submit(t)).submitted).toBe(false);
  });
  it("duplicates need an explicit override and the kill switch blocks everything", async () => {
    const af = createHook(document, { confirmTimeoutMs: 100 });
    fillRequired();
    await af.markSubmitted();
    expect(await af.submit(af.approve())).toMatchObject({ submitted: false, reason: expect.stringContaining("duplicate") });
    af.setKillSwitch(true);
    expect(await af.submit(af.approve({ overrideDuplicate: true }))).toMatchObject({ submitted: false, reason: expect.stringContaining("kill switch") });
    af.setKillSwitch(false);
    expect((await af.submit(af.approve({ overrideDuplicate: true }))).submitted).toBe(true);
  });
  it("submit accepts a promised token", async () => {
    const af = createHook(document, { confirmTimeoutMs: 100 });
    fillRequired();
    expect((await af.submit(Promise.resolve(af.approve()))).submitted).toBe(true);
  });
  it("fill never writes a sensitive key that is not explicit", async () => {
    const af = createHook(document);
    af.analyze();
    const r = await af.fill([{ field_id: "gender", key: "gender", value: "Female", source: "llm", confidence: 0.99, needs_review: false, reason: "guess" }]);
    expect(r.skipped[0]).toMatchObject({ field_id: "gender", reason: expect.stringContaining("sensitive") });
    expect((document.getElementById("gender") as HTMLSelectElement).value).toBe("");
  });
  it("fill reports unknown fields and a file for a non-upload", async () => {
    const af = createHook(document);
    af.analyze();
    const r = await af.fill([{ field_id: "nope", key: "email", value: "x", source: "profile", confidence: 1, needs_review: false, reason: "" }], { email: { name: "a.pdf", type: "application/pdf", base64: "eA==" } });
    expect(r.skipped.map((s) => s.field_id)).toEqual(["nope", "email"]);
  });
});

describe("nextStep (multi-step, never submits)", () => {
  it("moves to the next step and counts it", async () => {
    setBody(`<div data-automation-id="applyFlowPage"><div id="step"><label for="a">First name</label><input id="a"></div><button type="button" data-automation-id="bottom-navigation-next-button">Next</button></div>`);
    document.querySelector("button")!.addEventListener("click", () => { document.getElementById("step")!.innerHTML = `<label for="b">Email</label><input id="b" type="email">`; });
    const engine = new PageEngine({ stepWaitMs: 500 });
    expect(await engine.nextStep()).toEqual({ moved: true, step: 1 });
  });
  it("does not move when there is only a submit button", async () => {
    let submitted = 0;
    document.getElementById("application_form")!.addEventListener("submit", () => { submitted += 1; });
    expect(await new PageEngine({ stepWaitMs: 200 }).nextStep()).toEqual({ moved: false, step: 0 });
    expect(submitted).toBe(0);
  });
  it("refuses a Next button that is a form submit control", async () => {
    setBody(`<form id="f"><label for="a">Name</label><input id="a"><button type="submit">Continue</button></form>`);
    let submitted = 0;
    document.getElementById("f")!.addEventListener("submit", (e) => { e.preventDefault(); submitted += 1; });
    expect((await new PageEngine({ stepWaitMs: 100 }).nextStep()).moved).toBe(false);
    expect(submitted).toBe(0);
  });
});

describe("content script handler", () => {
  it("routes messages and asks the background for token checks", async () => {
    const approvals = new ApprovalService(new JsHmacSigner(randomBytes(32)), new MemoryStore());
    const sent: string[] = [];
    const send = async (m: ContentToBackground) => {
      sent.push(m.type);
      if (m.type === "af:approval.verify") return approvals.verify(m.token, m.expected);
      if (m.type === "af:approval.consume") return approvals.consume(m.token, m.expected);
      return false;
    };
    for (const [id, v] of [["first_name", "Asha"], ["last_name", "Verma"], ["email", "asha@example.test"]]) (document.getElementById(id) as HTMLInputElement).value = v;
    const engine = new PageEngine();
    const handle = createContentHandler(engine, send, { confirmTimeoutMs: 300 });
    expect(await handle({ type: "af:detect" })).toMatchObject({ ok: true, data: { platform: "greenhouse" } });
    expect(await handle({ type: "af:captcha" })).toEqual({ ok: true, data: false });
    const snap = (await handle({ type: "af:snapshot" })) as { ok: true; data: { fingerprint: string; valuesHash: string } };
    const token = await approvals.issue("a1", snap.data.fingerprint, snap.data.valuesHash);
    const r = await handle({ type: "af:submit", token });
    expect(r).toMatchObject({ ok: true, data: { submitted: true, verified: true } });
    expect(sent).toEqual(["af:kill.get", "af:approval.verify", "af:duplicate.check", "af:approval.consume"]);
    (document.getElementById("email") as HTMLInputElement).value = "";
    const snap2 = (await handle({ type: "af:snapshot" })) as { ok: true; data: { fingerprint: string; valuesHash: string } };
    const t2 = await approvals.issue("a2", snap2.data.fingerprint, snap2.data.valuesHash);
    expect(await handle({ type: "af:submit", token: t2 })).toMatchObject({ ok: true, data: { submitted: false, reason: expect.stringContaining("required") } });
    expect(await handle({ type: "bogus" } as never)).toEqual({ ok: false, error: "unknown message" });
  });
});
