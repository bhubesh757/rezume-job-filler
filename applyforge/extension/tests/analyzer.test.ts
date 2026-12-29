import { describe, expect, it, beforeEach } from "vitest";
import { FormAnalyzer, formFingerprint, readValue, valuesHash } from "../src/core/FormAnalyzer";
import { ValidationEngine } from "../src/core/ValidationEngine";
import { LinkedInAdapter } from "../src/adapters/linkedin";
import { setBody } from "./helpers";

const FORM = `
<form id="app"><h2>Personal details</h2>
  <label for="first_name">First Name *</label><input id="first_name" name="first_name" required>
  <label for="email">Email</label><input id="email" type="email" name="email" required>
  <label for="phone">Phone</label><input id="phone" type="tel" maxlength="15">
  <input type="hidden" name="token" value="x"><input type="password" id="pw" aria-label="Password">
  <label for="np">Notice period</label><select id="np"><option value="">Select</option><option>Immediate</option><option disabled>Never</option><option>1 month</option></select>
  <fieldset><legend>Willing to relocate?</legend><label><input type="radio" name="relocate" value="y" required>Yes</label><label><input type="radio" name="relocate" value="n">No</label></fieldset>
  <label><input type="checkbox" id="consent"> I agree to the privacy policy</label>
  <label for="cv">Resume</label><input type="file" id="cv" style="display:none">
  <div style="display:none"><label for="hidden1">Hidden</label><input id="hidden1"></div>
  <input id="dis" disabled aria-label="Disabled">
  <button type="submit">Submit application</button>
</form>`;

beforeEach(() => setBody(FORM));

describe("FormAnalyzer", () => {
  it("lists visible fillable fields as FieldDescriptors", () => {
    const fields = new FormAnalyzer(document).analyze();
    const ids = fields.map((f) => f.descriptor.field_id);
    expect(ids).toEqual(expect.arrayContaining(["first_name", "email", "phone", "np", "relocate", "consent", "cv"]));
    expect(ids).not.toContain("pw");
    expect(ids).not.toContain("hidden1");
    expect(ids).not.toContain("dis");
    expect(fields).toHaveLength(7);
  });
  it("builds descriptors per CONTRACTS.md", () => {
    const byId = new Map(new FormAnalyzer(document).analyze().map((f) => [f.descriptor.field_id, f.descriptor]));
    expect(byId.get("first_name")).toEqual({ field_id: "first_name", label: "First Name", name: "first_name", html_type: "text", required: true, options: [], maxlength: null, placeholder: "", section: "Personal details" });
    expect(byId.get("phone")).toMatchObject({ html_type: "tel", maxlength: 15, required: false });
    expect(byId.get("np")).toMatchObject({ html_type: "select", options: ["Immediate", "1 month"] });
    expect(byId.get("relocate")).toMatchObject({ html_type: "radio", label: "Willing to relocate?", options: ["Yes", "No"], required: true });
    expect(byId.get("consent")).toMatchObject({ html_type: "checkbox", label: "I agree to the privacy policy", options: [] });
    expect(byId.get("cv")).toMatchObject({ html_type: "file", label: "Resume" });
  });
  it("keeps ids stable across scans and assigns af-N to unnamed fields", () => {
    setBody(`<label>City <input class="c"></label><label>Town <input class="c"></label>`);
    const a = new FormAnalyzer(document);
    const first = a.analyze().map((f) => f.descriptor.field_id);
    const second = a.analyze().map((f) => f.descriptor.field_id);
    expect(first).toEqual(second);
    expect(first.every((id) => /^af-\d+$/.test(id))).toBe(true);
    expect(new Set(first).size).toBe(2);
  });
  it("does not reuse a duplicated DOM id", () => {
    setBody(`<label for="x">A</label><input id="x"><label>B <input id="x"></label>`);
    const ids = new FormAnalyzer(document).analyze().map((f) => f.descriptor.field_id);
    expect(new Set(ids).size).toBe(2);
    expect(ids.filter((i) => i === "x").length).toBeLessThanOrEqual(1);
  });
  it("finds fields inside open shadow DOM", () => {
    setBody(`<div id="host"></div>`);
    const shadow = document.getElementById("host")!.attachShadow({ mode: "open" });
    shadow.innerHTML = `<label for="s1">Shadow email</label><input id="s1" type="email">`;
    const fields = new FormAnalyzer(document).analyze();
    expect(fields.map((f) => f.descriptor.label)).toContain("Shadow email");
  });
  it("uses aria-labelledby, aria-label and nearby text for labels", () => {
    setBody(`<span id="l1">Expected CTC</span><input id="a" aria-labelledby="l1"><input id="b" aria-label="Current CTC"><div><p>Notice period in days</p><input id="c"></div>`);
    const labels = new FormAnalyzer(document).analyze().map((f) => f.descriptor.label);
    expect(labels).toEqual(["Expected CTC", "Current CTC", "Notice period in days"]);
  });
  it("reads Workday data-automation-id as the name", () => {
    setBody(`<div data-automation-id="formField-legalNameSection_firstName"><label for="i1">Given Name</label><input id="i1" data-automation-id="legalNameSection_firstName"></div>`);
    expect(new FormAnalyzer(document).analyze()[0].descriptor.name).toBe("legalNameSection_firstName");
  });
  it("scopes to the adapter's form root (LinkedIn modal)", () => {
    setBody(`<input aria-label="Search jobs" id="search"><div class="jobs-easy-apply-modal" role="dialog"><label for="m1">Phone</label><input id="m1"></div>`);
    const ids = new FormAnalyzer(document).analyze(new LinkedInAdapter()).map((f) => f.descriptor.field_id);
    expect(ids).toEqual(["m1"]);
  });
  it("reads values of every kind", () => {
    const a = new FormAnalyzer(document);
    const fields = a.analyze();
    (document.getElementById("first_name") as HTMLInputElement).value = "Asha";
    (document.querySelector("input[value=n]") as HTMLInputElement).checked = true;
    (document.getElementById("np") as HTMLSelectElement).selectedIndex = 3;
    (document.getElementById("consent") as HTMLInputElement).checked = true;
    const v = Object.fromEntries(fields.map((f) => [f.descriptor.field_id, readValue(f)]));
    expect(v).toMatchObject({ first_name: "Asha", relocate: "No", np: "1 month", consent: "true", cv: "", email: "" });
  });
  it("fingerprint tracks structure, values hash tracks answers", () => {
    const a = new FormAnalyzer(document);
    const f1 = formFingerprint(a.analyze(), "https://x.test/a?b=1");
    const v1 = valuesHash(a.analyze());
    (document.getElementById("first_name") as HTMLInputElement).value = "Asha";
    expect(formFingerprint(a.analyze(), "https://x.test/a")).toBe(f1);
    expect(valuesHash(a.analyze())).not.toBe(v1);
    document.getElementById("app")!.insertAdjacentHTML("beforeend", `<label for="new">New question</label><input id="new">`);
    expect(formFingerprint(a.analyze(), "https://x.test/a")).not.toBe(f1);
    expect(f1).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("ValidationEngine", () => {
  const run = () => new ValidationEngine().validate(new FormAnalyzer(document).analyze());
  it("flags required empty fields", () => {
    const r = run();
    expect(r.ok).toBe(false);
    expect(r.issues.filter((i) => i.code === "required").map((i) => i.field_id)).toEqual(expect.arrayContaining(["first_name", "email", "relocate"]));
  });
  it("checks email, phone, url, number and maxlength", () => {
    setBody(`<label for="e">Email</label><input id="e" type="email" value="nope"><label for="p">Phone</label><input id="p" type="tel" value="abc"><label for="u">Portfolio</label><input id="u" type="url" value="asha.example"><label for="n">Years</label><input id="n" type="text" value="x">`);
    (document.getElementById("n") as HTMLInputElement).type = "number";
    const codes = run().issues.map((i) => i.code);
    expect(codes).toEqual(expect.arrayContaining(["invalid_email", "invalid_phone", "invalid_url"]));
  });
  it("accepts a complete valid form", () => {
    setBody(`<label for="e">Email</label><input id="e" type="email" required value="asha@example.test"><label for="p">Phone</label><input id="p" type="tel" value="+91 90000 00001"><label for="u">Site</label><input id="u" type="url" value="https://asha.example.test">`);
    expect(run()).toEqual({ ok: true, issues: [] });
  });
  it("reports errors the page marks with aria-invalid", () => {
    setBody(`<label for="x">Name</label><input id="x" value="A" aria-invalid="true" aria-describedby="xe"><span id="xe">Name is too short</span>`);
    expect(run().issues[0]).toMatchObject({ code: "page_error", message: "Name is too short" });
  });
  it("text fields labelled email get a warning, not an error", () => {
    setBody(`<label for="x">Email</label><input id="x" value="not-an-email">`);
    const r = run();
    expect(r.ok).toBe(true);
    expect(r.issues[0]).toMatchObject({ severity: "warning" });
  });
  it("too long values", () => {
    setBody(`<label for="x">Bio</label><textarea id="x" maxlength="3"></textarea>`);
    (document.getElementById("x") as HTMLTextAreaElement).value = "abcdef";
    expect(run().issues.map((i) => i.code)).toContain("too_long");
  });
});
