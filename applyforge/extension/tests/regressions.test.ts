// Cases found by running dist-test/engine.iife.js against the synthetic replica forms in real Chrome.
import { describe, expect, it } from "vitest";
import { closestOption, degreeLevel, searchTerms } from "../src/core/options";
import { LocalFieldMapper } from "../src/core/LocalFieldMapper";
import { FieldClassifier } from "../src/core/FieldClassifier";
import { FormAnalyzer, stripRequired } from "../src/core/FormAnalyzer";
import { ReactInputHandler, chipsShow } from "../src/core/handlers/ReactInputHandler";
import { CompanyAdapterRegistry } from "../src/core/CompanyAdapterRegistry";
import { IcimsAdapter } from "../src/adapters/icims";
import { asha, field, setBody } from "./helpers";

describe("replica regressions", () => {
  it("a Lever page with #application-form is not taken for Greenhouse", () => {
    setBody(`<div class="posting-headline"><h2>Engineer</h2></div><form id="application-form" class="application-form"><input name="urls[LinkedIn]"></form>`);
    expect(new CompanyAdapterRegistry().resolve("http://127.0.0.1:8765/lever/apply.html", document).platform).toBe("lever");
  });
  it("strips ✱ and (required) markers from labels and marks them required", () => {
    expect(stripRequired("Resume/CV✱")).toBe("Resume/CV");
    expect(stripRequired("Phone (required)")).toBe("Phone");
    setBody(`<label for="x">Full name✱</label><input id="x">`);
    expect(new FormAnalyzer(document).analyze()[0].descriptor).toMatchObject({ label: "Full name", required: true });
  });
  it("split experience pickers: years and months", () => {
    const m = new LocalFieldMapper();
    const p = asha({ total_experience_years: 3.5 });
    expect(m.mapOne(field({ field_id: "exp-years", label: "Total Experience", html_type: "select", options: ["0 Years", "3 Years", "4 Years"] }), p).value).toBe("3 Years");
    expect(m.mapOne(field({ field_id: "exp-months", label: "Total Experience", html_type: "select", options: ["0 Months", "6 Months", "11 Months"] }), p).value).toBe("6 Months");
  });
  it("phone device type and country code are not the phone number", () => {
    const c = new FieldClassifier();
    expect(c.classify(field({ label: "Phone Device Type" })).key).toBe("unknown");
    expect(c.classify(field({ label: "Phone country code" })).key).toBe("phone_country_code");
    expect(c.classify(field({ label: "Mobile phone number" })).key).toBe("phone");
  });
  it("autocomplete search terms and word-overlap matching", () => {
    expect(searchTerms("Bengaluru, India")).toEqual(["Bengaluru", "Bengaluru, India"]);
    expect(closestOption(["Bengaluru / Bangalore", "Chennai"], "Bengaluru, India")?.text).toBe("Bengaluru / Bangalore");
  });
  it("degree abbreviations match level words", () => {
    expect(degreeLevel("B.Tech Computer Science")).toBe("Bachelor");
    expect(degreeLevel("M.Sc")).toBe("Master");
    expect(closestOption(["High School", "Bachelor's Degree", "Master's Degree"], "B.Tech")?.text).toBe("Bachelor's Degree");
  });
  it("chip inputs that clear the box count as filled when chips show", async () => {
    setBody(`<div class="chips"><input id="k" aria-label="Key skills"></div>`);
    const input = document.getElementById("k") as HTMLInputElement;
    input.addEventListener("change", () => {
      for (const s of input.value.split(",")) { const c = document.createElement("span"); c.className = "chip"; c.textContent = s.trim(); input.before(c); }
      input.value = "";
    });
    const f = new FormAnalyzer(document).analyze()[0];
    expect(await new ReactInputHandler().fill(f, "Python, SQL")).toMatchObject({ ok: true });
    expect(chipsShow(input, "Go")).toBe(false);
  });
  it("iCIMS works inside its same-origin content iframe", () => {
    setBody(`<div class="iCIMS_MainWrapper"><iframe id="icims_content_iframe"></iframe></div>`);
    const frame = document.getElementById("icims_content_iframe") as HTMLIFrameElement;
    frame.contentDocument!.body.innerHTML = `<h1 class="iCIMS_Header">Data Analyst</h1><form><label for="fn">First Name</label><input id="fn"><button type="submit">Submit</button></form>`;
    const icims = new IcimsAdapter();
    expect(icims.formRoot(document)).toBe(frame.contentDocument);
    expect(icims.submitButton(document)?.textContent).toBe("Submit");
    expect(icims.jobInfo(document).title).toBe("Data Analyst");
    frame.contentDocument!.body.insertAdjacentHTML("beforeend", "<p>Thank you for your application.</p>");
    expect(icims.confirmation(document)).toBe(true);
    expect(new FormAnalyzer(document).analyze(icims).map((x) => x.descriptor.field_id)).toEqual(["fn"]);
  });
});
