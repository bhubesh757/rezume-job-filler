import { describe, expect, it, vi, beforeEach } from "vitest";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { FormAnalyzer, type AnalyzedField } from "../src/core/FormAnalyzer";
import { ReactInputHandler, toIsoDate } from "../src/core/handlers/ReactInputHandler";
import { DropdownHandler } from "../src/core/handlers/DropdownHandler";
import { RadioCheckboxHandler } from "../src/core/handlers/RadioCheckboxHandler";
import { AutocompleteHandler } from "../src/core/handlers/AutocompleteHandler";
import { FileUploadHandler, acceptAllows, type FileAttacher } from "../src/core/handlers/FileUploadHandler";
import { setBody } from "./helpers";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const ctx = { waitMs: 600 };
function analyze(): Map<string, AnalyzedField> {
  return new Map(new FormAnalyzer(document).analyze().map((f) => [f.descriptor.field_id, f]));
}

/** jsdom has no DataTransfer: define `files` on the instance instead. */
const fakeAttacher: FileAttacher = (input, files) => {
  Object.defineProperty(input, "files", { configurable: true, value: Object.assign([...files], { item: (i: number) => files[i] ?? null }) });
};

beforeEach(() => { document.body.innerHTML = ""; });

describe("ReactInputHandler", () => {
  it("fills a React-controlled input so React state updates", async () => {
    const seen: string[] = [];
    function Form() {
      const [v, setV] = useState("");
      return <form><label htmlFor="fn">First name</label><input id="fn" value={v} onChange={(e) => { setV(e.target.value); seen.push(e.target.value); }} /><p data-testid="echo">{v}</p></form>;
    }
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => { root.render(<Form />); });
    const f = analyze().get("fn")!;
    let out;
    await act(async () => { out = await new ReactInputHandler().fill(f, "Asha"); });
    expect(out).toMatchObject({ ok: true });
    expect(seen).toContain("Asha");
    expect(host.querySelector("[data-testid=echo]")!.textContent).toBe("Asha");
    await act(async () => root.unmount());
  });
  it("fires input, change and blur", async () => {
    setBody(`<label for="e">Email</label><input id="e" type="email">`);
    const events: string[] = [];
    const el = document.getElementById("e")!;
    for (const t of ["input", "change", "blur"]) el.addEventListener(t, () => events.push(t));
    await new ReactInputHandler().fill(analyze().get("e")!, "asha@example.test");
    expect(events).toEqual(["input", "change", "blur"]);
  });
  it("fills textareas and trims to maxlength", async () => {
    setBody(`<label for="t">About</label><textarea id="t" maxlength="5"></textarea>`);
    const r = await new ReactInputHandler().fill(analyze().get("t")!, "Hello world");
    expect(r).toMatchObject({ ok: true, written: "Hello" });
  });
  it("converts dates for date inputs", async () => {
    setBody(`<label for="d">Start date</label><input id="d" type="date">`);
    expect(await new ReactInputHandler().fill(analyze().get("d")!, "31/01/2026")).toMatchObject({ ok: true, written: "2026-01-31" });
    expect(await new ReactInputHandler().fill(analyze().get("d")!, "not a date")).toMatchObject({ ok: false });
    expect(toIsoDate("2026-02-03")).toBe("2026-02-03");
  });
  it("refuses read-only inputs", async () => {
    setBody(`<label for="r">Name</label><input id="r" readonly>`);
    expect((await new ReactInputHandler().fill(analyze().get("r")!, "x")).ok).toBe(false);
  });
  it("handles only text kinds", () => {
    setBody(`<label for="s">S</label><select id="s"><option>a</option></select>`);
    expect(new ReactInputHandler().canHandle(analyze().get("s")!)).toBe(false);
  });
});

describe("DropdownHandler", () => {
  const html = `<label for="np">Notice period</label><select id="np"><option value="">Select…</option><option value="0">Immediate</option><option value="30">1 month</option><option value="90">3 months</option></select>`;
  it("selects an exact option and fires change", async () => {
    setBody(html);
    const change = vi.fn();
    document.getElementById("np")!.addEventListener("change", change);
    const r = await new DropdownHandler().fill(analyze().get("np")!, "3 months");
    expect(r).toMatchObject({ ok: true, written: "3 months" });
    expect((document.getElementById("np") as HTMLSelectElement).value).toBe("90");
    expect(change).toHaveBeenCalledOnce();
  });
  it("selects by numeric range with a unit", async () => {
    setBody(html);
    const r = await new DropdownHandler(() => "days").fill(analyze().get("np")!, "30");
    expect(r.written).toBe("1 month");
  });
  it("matches by option value", async () => {
    setBody(html);
    expect((await new DropdownHandler().fill(analyze().get("np")!, "0")).written).toBe("Immediate");
  });
  it("reports no match and leaves the select alone", async () => {
    setBody(html);
    const r = await new DropdownHandler().fill(analyze().get("np")!, "Next year");
    expect(r.ok).toBe(false);
    expect((document.getElementById("np") as HTMLSelectElement).selectedIndex).toBe(0);
  });
  it("closest option for yes/no", async () => {
    setBody(`<label for="w">Relocate?</label><select id="w"><option value="">--</option><option value="y">Yes, I can relocate</option><option value="n">No</option></select>`);
    expect((await new DropdownHandler().fill(analyze().get("w")!, true)).written).toBe("Yes, I can relocate");
  });
});

describe("RadioCheckboxHandler", () => {
  it("checks the matching radio", async () => {
    setBody(`<fieldset><legend>Willing to relocate?</legend><label><input type="radio" name="rel" value="y"> Yes</label><label><input type="radio" name="rel" value="n"> No</label></fieldset>`);
    const f = analyze().get("rel")!;
    expect(f.descriptor.options).toEqual(["Yes", "No"]);
    const r = await new RadioCheckboxHandler().fill(f, "No");
    expect(r.ok).toBe(true);
    expect((document.querySelector("input[value=n]") as HTMLInputElement).checked).toBe(true);
  });
  it("radio by boolean and by value", async () => {
    setBody(`<p>Authorized?</p><div><label><input type="radio" name="a" value="yes"> Yes</label><label><input type="radio" name="a" value="no"> No</label></div>`);
    expect((await new RadioCheckboxHandler().fill(analyze().get("a")!, true)).written).toBe("Yes");
    expect((await new RadioCheckboxHandler().fill(analyze().get("a")!, "no")).written).toBe("No");
  });
  it("ticks and unticks a single checkbox", async () => {
    setBody(`<label><input type="checkbox" id="c"> I am willing to relocate</label>`);
    const f = analyze().get("c")!;
    expect((await new RadioCheckboxHandler().fill(f, true)).ok).toBe(true);
    expect((document.getElementById("c") as HTMLInputElement).checked).toBe(true);
    await new RadioCheckboxHandler().fill(f, false);
    expect((document.getElementById("c") as HTMLInputElement).checked).toBe(false);
    expect((await new RadioCheckboxHandler().fill(f, "perhaps")).ok).toBe(false);
  });
  it("sets a checkbox group to exactly the wanted options", async () => {
    setBody(`<fieldset><legend>Skills</legend><label><input type="checkbox" name="sk" value="py"> Python</label><label><input type="checkbox" name="sk" value="go" checked> Go</label><label><input type="checkbox" name="sk" value="re"> React</label></fieldset>`);
    const r = await new RadioCheckboxHandler().fill(analyze().get("sk")!, ["Python", "React"]);
    expect(r.ok).toBe(true);
    expect(Array.from(document.querySelectorAll<HTMLInputElement>("input")).map((i) => i.checked)).toEqual([true, false, true]);
  });
  it("fails when no radio matches", async () => {
    setBody(`<fieldset><legend>Q</legend><label><input type="radio" name="q" value="1"> One</label></fieldset>`);
    expect((await new RadioCheckboxHandler().fill(analyze().get("q")!, "Seven")).ok).toBe(false);
  });
});

describe("AutocompleteHandler", () => {
  function mountCombobox(delay = 30) {
    setBody(`<label for="loc">Location</label><div class="select"><input id="loc" role="combobox" aria-controls="loc-list" aria-expanded="false"><ul id="loc-list" role="listbox" hidden></ul><span data-af-selected></span></div>`);
    const input = document.getElementById("loc") as HTMLInputElement;
    const list = document.getElementById("loc-list")!;
    input.addEventListener("input", () => {
      setTimeout(() => {
        const q = input.value.toLowerCase();
        list.innerHTML = ["Bengaluru, India", "Bengaluru Rural, India", "Pune, India"].filter((c) => c.toLowerCase().includes(q.split(",")[0]))
          .map((c) => `<li role="option">${c}</li>`).join("");
        list.hidden = false;
        input.setAttribute("aria-expanded", "true");
        list.querySelectorAll("li").forEach((li) => li.addEventListener("click", () => { input.value = li.textContent!; list.hidden = true; }));
      }, delay);
    });
    return input;
  }
  it("types, waits for the listbox, clicks the best option", async () => {
    const input = mountCombobox();
    const r = await new AutocompleteHandler().fill(analyze().get("loc")!, "Bengaluru, India", ctx);
    expect(r).toMatchObject({ ok: true, written: "Bengaluru, India" });
    expect(input.value).toBe("Bengaluru, India");
  });
  it("gives up when no options appear", async () => {
    setBody(`<label for="x">City</label><input id="x" role="combobox">`);
    const r = await new AutocompleteHandler(undefined, 20).fill(analyze().get("x")!, "Pune", { waitMs: 100 });
    expect(r).toMatchObject({ ok: false, reason: "the dropdown showed no options" });
  });
  it("reports when no option matches", async () => {
    mountCombobox(5);
    const r = await new AutocompleteHandler(undefined, 20).fill(analyze().get("loc")!, "Bengaluru Zzz", { waitMs: 200 });
    expect(r.ok).toBe(false);
  });
  it("uses datalist inputs directly", async () => {
    setBody(`<label for="dl">Country</label><input id="dl" list="countries"><datalist id="countries"><option value="India"><option value="Nepal"></datalist>`);
    const f = analyze().get("dl")!;
    expect(f.descriptor.options).toEqual(["India", "Nepal"]);
    expect((await new AutocompleteHandler().fill(f, "India", ctx)).ok).toBe(true);
  });
  it("opens an element combobox (div role=combobox) and picks an option", async () => {
    setBody(`<span id="lbl">Degree</span><div id="deg" role="combobox" aria-labelledby="lbl" aria-controls="deg-list" tabindex="0">Select one</div><ul id="deg-list" role="listbox" hidden><li role="option">B.Tech</li><li role="option">M.Tech</li></ul>`);
    const box = document.getElementById("deg")!;
    const list = document.getElementById("deg-list")!;
    box.addEventListener("click", () => { list.hidden = false; });
    list.querySelectorAll("li").forEach((li) => li.addEventListener("click", () => { box.textContent = li.textContent; list.hidden = true; }));
    const f = analyze().get("deg")!;
    expect(f.descriptor.label).toBe("Degree");
    const r = await new AutocompleteHandler(undefined, 20).fill(f, "M.Tech", ctx);
    expect(r).toMatchObject({ ok: true, written: "M.Tech" });
  });
});

describe("FileUploadHandler", () => {
  const spec = { name: "asha-resume.pdf", type: "application/pdf", base64: btoa("%PDF-1.4 synthetic") };
  it("attaches a file and fires change", async () => {
    setBody(`<label for="cv">Resume/CV</label><input id="cv" type="file" accept=".pdf,.docx">`);
    const change = vi.fn();
    document.getElementById("cv")!.addEventListener("change", change);
    const r = await new FileUploadHandler(fakeAttacher).fill(analyze().get("cv")!, null, { ...ctx, file: spec });
    expect(r).toMatchObject({ ok: true, written: "asha-resume.pdf" });
    expect(change).toHaveBeenCalled();
    expect((document.getElementById("cv") as HTMLInputElement).files![0].size).toBe("%PDF-1.4 synthetic".length);
  });
  it("respects the accept list", async () => {
    setBody(`<label for="cv">Resume</label><input id="cv" type="file" accept=".docx">`);
    expect((await new FileUploadHandler(fakeAttacher).fill(analyze().get("cv")!, null, { ...ctx, file: spec })).ok).toBe(false);
    expect(acceptAllows("application/*", "a.pdf", "application/pdf")).toBe(true);
    expect(acceptAllows("", "a.exe", "")).toBe(true);
  });
  it("needs a file and valid base64", async () => {
    setBody(`<label for="cv">Resume</label><input id="cv" type="file">`);
    const f = analyze().get("cv")!;
    expect((await new FileUploadHandler(fakeAttacher).fill(f, null, ctx)).ok).toBe(false);
    expect((await new FileUploadHandler(fakeAttacher).fill(f, null, { ...ctx, file: { ...spec, base64: "@@@" } })).ok).toBe(false);
  });
  it("reports when DataTransfer is unavailable (default attacher in jsdom)", async () => {
    setBody(`<label for="cv">Resume</label><input id="cv" type="file">`);
    const r = await new FileUploadHandler().fill(analyze().get("cv")!, null, { ...ctx, file: spec });
    expect(r.ok).toBe(false);
  });
});
