// The six engine bugs found by the synthetic-form Playwright suite (e2e/), reproduced in jsdom.
import { describe, expect, it } from "vitest";
import { GreenhouseAdapter, LeverAdapter, NaukriAdapter } from "../src/adapters";
import { CompanyAdapterRegistry } from "../src/core/CompanyAdapterRegistry";
import { FieldClassifier } from "../src/core/FieldClassifier";
import { LocalFieldMapper } from "../src/core/LocalFieldMapper";
import { FormAnalyzer } from "../src/core/FormAnalyzer";
import { ReactInputHandler } from "../src/core/handlers/ReactInputHandler";
import { AutocompleteHandler } from "../src/core/handlers/AutocompleteHandler";
import { defaultHandlers } from "../src/core/AutofillEngine";
import { closestOption, searchTerms } from "../src/core/options";
import { asha, field, setBody } from "./helpers";

const only = () => new FormAnalyzer(document).analyze()[0];

describe("bug 1: adapter detection is specific and score-based", () => {
  const leverPage = `<div class="posting-headline"><h2>Engineer</h2></div>
    <form id="application_form" class="application-form"><ul><li class="application-question"><input name="urls[LinkedIn]"></li></ul></form>`;

  it("Greenhouse does not claim a page by a generic form id alone", () => {
    setBody(`<form id="application_form"><input name="first_name"><input name="email"></form>`);
    expect(new GreenhouseAdapter().detect("http://127.0.0.1:8000/careers/apply.html", document)).toBe(false);
    setBody(`<form id="application-form"><input name="name"></form>`);
    expect(new GreenhouseAdapter().detect("http://127.0.0.1:8000/apply.html", document)).toBe(false);
  });

  it("the best-scoring adapter wins, whatever the registry order", () => {
    setBody(leverPage);
    const greenhouseFirst = new CompanyAdapterRegistry([new GreenhouseAdapter(), new NaukriAdapter(), new LeverAdapter()]);
    expect(greenhouseFirst.resolve("https://jobs.lever.co/fabrikam/123/apply", document).platform).toBe("lever");
    expect(greenhouseFirst.resolve("http://127.0.0.1:8000/lever/apply.html", document).platform).toBe("lever");
  });

  it("a platform's own host outweighs another platform's markers", () => {
    setBody(`<div id="grnhse_app"></div><form id="application_form"><input name="job_application[first_name]"></form>`);
    const reg = new CompanyAdapterRegistry([new LeverAdapter(), new GreenhouseAdapter()]);
    expect(reg.resolve("https://boards.greenhouse.io/x/jobs/1", document).platform).toBe("greenhouse");
    expect(reg.resolve("http://127.0.0.1:8000/embedded.html", document).platform).toBe("greenhouse");
  });

  it("scores are exposed and zero for unrelated pages", () => {
    setBody(`<h1>Recipes</h1>`);
    expect(new LeverAdapter().score("https://cooking.example.test/", document)).toBe(0);
    expect(new LeverAdapter().score("https://jobs.lever.co/x", document)).toBeGreaterThanOrEqual(100);
  });
});

describe("bug 2: phone country-code selects get a dial code, not the phone number", () => {
  const c = new FieldClassifier();
  const m = new LocalFieldMapper();
  const options = ["India (+91)", "United States (+1)", "United Kingdom (+44)", "Singapore (+65)"];

  it("classifies country-code controls as phone_country_code", () => {
    expect(c.classify(field({ label: "Phone country code", html_type: "select", options })).key).toBe("phone_country_code");
    expect(c.classify(field({ label: "Country / dialling code" })).key).toBe("phone_country_code");
    expect(c.classify(field({ label: "", name: "phoneNumber-country", html_type: "select", options })).key).toBe("phone_country_code");
    expect(c.classify(field({ label: "Mobile number (include country code)" })).key).toBe("phone");
    expect(c.classify(field({ label: "Country" })).key).toBe("country");
  });

  it("picks the option with the profile country's dial code", () => {
    const sel = field({ label: "Phone country code", html_type: "select", options });
    expect(m.mapOne(sel, asha({ country: "India" }))).toMatchObject({ key: "phone_country_code", value: "India (+91)", needs_review: false });
    expect(m.mapOne(sel, asha({ country: "United States", phone: "+1 555 0100" })).value).toBe("United States (+1)");
    expect(m.mapOne(sel, asha({ country: "", phone: "+44 20 7946 0000" })).value).toBe("United Kingdom (+44)");
    expect(m.mapOne(field({ label: "Country code" }), asha({ country: "India" })).value).toBe("+91");
  });

  it("never writes the phone number into it", () => {
    const sel = field({ label: "Phone country code", html_type: "select", options });
    expect(m.mapOne(sel, asha({ country: "Atlantis", phone: "98765 43210" })).value).toBeNull();
  });
});

describe("bug 3: numeric questions are whole numbers; per-skill years are never guessed", () => {
  const m = new LocalFieldMapper();

  it("does not derive per-skill years from total experience", () => {
    const q = field({ label: "How many years of work experience do you have with Python?", name: "yearsPython" });
    const out = m.mapOne(q, asha({ total_experience_years: 3.5 }));
    expect(out.value).toBeNull();
    expect(out.needs_review).toBe(true);
    expect(m.mapOne(field({ label: "Years of experience in Kubernetes" }), asha()).value).toBeNull();
  });

  it("uses explicit skill years when the profile has them", () => {
    const q = field({ label: "How many years of work experience do you have with Python?", name: "yearsPython" });
    expect(m.mapOne(q, asha({ skill_years: { python: 2 } })).value).toBe("2");
  });

  it("total experience questions still get the profile's experience", () => {
    const q = field({ label: "How many years of total professional experience do you have?", name: "yearsTotal" });
    expect(m.mapOne(q, asha({ total_experience_years: 3.5 })).value).toBe("3");
  });

  it("whole-number hints round down: inputmode=numeric, data-numeric, pattern, type=number default step", async () => {
    const h = new ReactInputHandler();
    for (const html of [`<input inputmode="numeric" aria-label="Years">`, `<input data-numeric="whole" aria-label="Years">`,
      `<input pattern="\\d{1,2}" aria-label="Years">`, `<input type="number" aria-label="Years">`, `<input type="number" step="1" aria-label="Years">`]) {
      setBody(html);
      const f = only();
      expect(await h.fill(f, "3.5"), html).toMatchObject({ ok: true, written: "3" });
      expect((f.element as HTMLInputElement).value).toBe("3");
    }
  });

  it("decimal-friendly inputs keep the fraction", async () => {
    const h = new ReactInputHandler();
    for (const html of [`<input type="number" step="0.5" aria-label="Years">`, `<input type="number" step="any" aria-label="Years">`, `<input inputmode="decimal" aria-label="CTC">`, `<input aria-label="CTC">`]) {
      setBody(html);
      expect(await h.fill(only(), "3.5"), html).toMatchObject({ ok: true, written: "3.5" });
    }
  });
});

describe("bug 4: split years / months experience pickers", () => {
  const m = new LocalFieldMapper();
  const years = ["0 Years", "1 Year", "2 Years", "3 Years", "4 Years", "5 Years", "10+ Years"];
  const months = Array.from({ length: 12 }, (_, i) => `${i} Month${i === 1 ? "" : "s"}`);
  const y = field({ field_id: "exp-years", name: "totalExpYears", label: "Total Experience Years", html_type: "select", options: years });
  const mo = field({ field_id: "exp-months", name: "totalExpMonths", label: "Total Experience Months", html_type: "select", options: months });

  it("3.5 years -> 3 Years + 6 Months", () => {
    expect(m.mapOne(y, asha({ total_experience_years: 3.5 })).value).toBe("3 Years");
    expect(m.mapOne(mo, asha({ total_experience_years: 3.5 })).value).toBe("6 Months");
  });

  it("months never reach 12: 3.96 years -> 4 Years + 0 Months", () => {
    expect(m.mapOne(y, asha({ total_experience_years: 3.96 })).value).toBe("4 Years");
    expect(m.mapOne(mo, asha({ total_experience_years: 3.96 })).value).toBe("0 Months");
  });

  it("a months box found by its label only, and a plain months text box", () => {
    const byLabel = field({ field_id: "x1", label: "Total Experience Months", html_type: "select", options: months });
    expect(m.mapOne(byLabel, asha({ total_experience_years: 2.25 })).value).toBe("3 Months");
    expect(m.mapOne(field({ field_id: "x2", name: "expMonths", label: "Total experience (months)" }), asha({ total_experience_years: 3.5 })).value).toBe("6");
  });
});

describe("bug 5: location autocompletes search by city first and match options fuzzily", () => {
  it("search terms go from the city token to the full string", () => {
    expect(searchTerms("Bengaluru, Karnataka, India")).toEqual(["Bengaluru", "Bengaluru, Karnataka", "Bengaluru, Karnataka, India"]);
    expect(searchTerms("Pune")).toEqual(["Pune"]);
  });

  it("matches options by fuzzy tokens", () => {
    expect(closestOption(["Bengaluru / Bangalore", "Chennai"], "Bengaluru, Karnataka, India")?.text).toBe("Bengaluru / Bangalore");
    expect(closestOption(["Bengalooru", "Chennai", "Mumbai"], "Bengaluru, Karnataka, India")?.text).toBe("Bengalooru");
    expect(closestOption(["Chennai", "Mumbai"], "Bengaluru, Karnataka, India")).toBeUndefined();
  });

  it("types the city first on a strict suggestor", async () => {
    setBody(`<label for="loc">Current Location</label><input id="loc" role="combobox" aria-autocomplete="list" aria-controls="lb"><ul id="lb" role="listbox" hidden></ul>`);
    const input = document.getElementById("loc") as HTMLInputElement;
    const lb = document.getElementById("lb")!;
    const typed: string[] = [];
    input.addEventListener("input", () => {
      typed.push(input.value);
      lb.innerHTML = "";
      const q = input.value.toLowerCase();
      if (q && "bengaluru / bangalore".startsWith(q)) {
        const li = document.createElement("li"); li.setAttribute("role", "option"); li.textContent = "Bengaluru / Bangalore";
        li.addEventListener("click", () => { input.value = "Bengaluru / Bangalore"; lb.hidden = true; });
        lb.appendChild(li);
      }
      lb.hidden = !lb.children.length;
    });
    const out = await new AutocompleteHandler(undefined, 5).fill(only(), "Bengaluru, Karnataka, India", { waitMs: 200 });
    expect(out).toMatchObject({ ok: true, written: "Bengaluru / Bangalore" });
    expect(typed[0]).toBe("Bengaluru");
  });
});

describe("bug 6: chip inputs commit each item and are verified by the chips", () => {
  const chipBox = (commitOn: "enter" | "blur") => {
    setBody(`<label for="ks">Key Skills</label><div class="chips-container" id="box"><input id="ks" placeholder="Type a skill and press Enter"></div>`);
    const input = document.getElementById("ks") as HTMLInputElement;
    const add = () => { const v = input.value.trim(); if (!v) return; const c = document.createElement("span"); c.className = "chip"; c.dataset.skill = v; c.textContent = v; input.before(c); input.value = ""; };
    if (commitOn === "enter") input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); add(); } });
    else input.addEventListener("blur", add);
    return input;
  };
  const chips = () => Array.from(document.querySelectorAll<HTMLElement>("#box .chip")).map((c) => c.dataset.skill);

  it("the autocomplete handler owns chip inputs", () => {
    chipBox("enter");
    const handler = defaultHandlers(() => "skills").find((h) => h.canHandle(only()));
    expect(handler?.name).toBe("autocomplete");
  });

  it("presses Enter per item on Enter-commit chip inputs", async () => {
    const input = chipBox("enter");
    const out = await new AutocompleteHandler(undefined, 5).fill(only(), "Python, FastAPI, React", { waitMs: 100 });
    expect(chips()).toEqual(["Python", "FastAPI", "React"]);
    expect(input.value).toBe("");
    expect(out.ok).toBe(true);
  });

  it("blurs per item on blur-commit chip inputs", async () => {
    chipBox("blur");
    const out = await new AutocompleteHandler(undefined, 5).fill(only(), ["Python", "Kubernetes"], { waitMs: 100 });
    expect(chips()).toEqual(["Python", "Kubernetes"]);
    expect(out.ok).toBe(true);
  });

  it("fails when no chips were created even though the box holds the text", async () => {
    setBody(`<label for="ks">Key Skills</label><div class="chips-container"><input id="ks" placeholder="Type a skill and press Enter"></div>`);
    const out = await new AutocompleteHandler(undefined, 5).fill(only(), "Python, SQL", { waitMs: 100 });
    expect(out.ok).toBe(false);
  });
});

describe("demo regression: notice period options ending in 0 days", () => {
  it("does not read '30/60/90 days' as immediate", async () => {
    const { closestOption, rangeOf } = await import("../src/core/options");
    const o = ["Immediate", "15 days", "30 days", "60 days", "90 days"];
    expect(rangeOf("60 days", "days")).toEqual([60, 60]);
    expect(rangeOf("0 days", "days")).toEqual([0, 0]);
    expect(closestOption(o, "60", "days")?.text).toBe("60 days");
    expect(closestOption(o, "30", "days")?.text).toBe("30 days");
    expect(closestOption(o, "0", "days")?.text).toBe("Immediate");
  });
});

describe("demo regression: company shown as 'at X'", () => {
  it("strips a leading 'at' from the company name", async () => {
    document.body.innerHTML = `<div id="header"><h1 class="app-title">Platform Engineer</h1><span class="company-name">at Northwind Robotics</span></div><div id="content">Build things.</div>`;
    const { JobExtractor } = await import("../src/core/JobExtractor");
    const job = new JobExtractor(new CompanyAdapterRegistry([new GreenhouseAdapter()])).extract("https://boards.greenhouse.io/northwind/jobs/1", document);
    expect(job.company).toBe("Northwind Robotics");
  });
});
