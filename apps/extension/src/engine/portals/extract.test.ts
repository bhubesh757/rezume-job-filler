// Job capture (#21): portal detection, the pure snapshot → JobCapture step, and JSON-LD JobPosting parsing.
// The DOM layer runs on the HTML fixtures in headless Chrome: node src/engine/portals/__fixtures__/run.mjs
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import bundledJson from "../../rules/default-rules.json";
import { mergeRules, type RulesData } from "../rules/validate";
import { CAPTURE_LIMITS, captureFromSnapshot, extractJobCapture, portalFor, portalOnHost, splitLocations, type PortalSnapshot } from "./extract";
import { decodeEntities, findJobPosting, formatAmount, htmlToText, jsonLdFromHtml, parseJsonLd, postingFromJsonLd, salaryOf } from "./jsonld";

const rules = bundledJson as unknown as RulesData;
const fixture = (name: string) => readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), "utf8");
const snap = (url: string, over: Partial<PortalSnapshot> = {}): PortalSnapshot => ({ url, docTitle: "", jsonLd: [], fields: {}, ...over });
const NAUKRI = "https://www.naukri.com/job-listings-platform-engineer-krishna-cloud-bengaluru-3-to-5-years-011226000111";
const FOUNDIT = "https://www.foundit.in/job/sre-tapti-cloudworks-pune-30000001";
const INSTAHYRE = "https://www.instahyre.com/job-300001-sre-at-narmada-logistics-bangalore/";

describe("portalFor / portalOnHost", () => {
  it.each<[string, string | undefined]>([
    [NAUKRI, "naukri"],
    ["https://naukri.com/job-listings-x-1", "naukri"],
    ["https://www.naukri.com/software-engineer-jobs-in-pune", undefined],
    [FOUNDIT, "foundit"],
    ["https://www.foundit.sg/job/data-analyst-1", "foundit"],
    ["https://www.foundit.in/srp/results?query=java", undefined],
    [INSTAHYRE, "instahyre"],
    ["https://www.instahyre.com/candidate/opportunities/", undefined],
    ["https://www.linkedin.com/jobs/view/1234567890/", "linkedin"],
    ["https://in.indeed.co.in/viewjob?jk=abc", "indeed"],
    ["https://www.naukri.com.evil.test/job-listings-x", undefined],
    ["https://notnaukri.com/job-listings-x", undefined],
    ["javascript:alert(1)", undefined],
    ["not a url", undefined],
    ["https://careers.acme.example/jobs/1", undefined],
  ])("%s → %s", (url, portal) => {
    expect(portalFor(url, rules)?.portal).toBe(portal);
  });
  it("portalOnHost names the portal on any page of its host", () => {
    expect(portalOnHost("https://www.naukri.com/software-engineer-jobs-in-pune", rules)?.portal).toBe("naukri");
  });
});

describe("splitLocations", () => {
  it.each<[string[], string[]]>([
    [["Bengaluru, Hyderabad, Pune"], ["Bengaluru", "Hyderabad", "Pune"]],
    [["Pune / Mumbai"], ["Pune", "Mumbai"]],
    [["Noida", "Gurgaon", "noida"], ["Noida", "Gurgaon"]],
    [["Chennai +2 more"], ["Chennai"]],
    [["Hyderabad( Gachibowli )", "(Remote)"], ["Hyderabad (Gachibowli)", "Remote"]],
    [["Locations:", "Kochi | Thrissur"], ["Kochi", "Thrissur"]],
    [["Bangalore and Remote"], ["Bangalore", "Remote"]],
    [["  ", ""], []],
  ])("%j → %j", (texts, places) => {
    expect(splitLocations(texts)).toEqual(places);
  });
});

describe("captureFromSnapshot: portal pages", () => {
  it("uses the portal's selector texts", () => {
    const c = captureFromSnapshot(snap(NAUKRI, { fields: { title: ["Platform Engineer"], company: ["Krishna Cloud", "(80 Reviews)"], location: ["Bengaluru", "Mysuru"], salary: ["10-15 Lacs P.A."], description: ["Run Kubernetes.\n\n\nOwn Terraform."] } }), rules);
    expect(c).toEqual({ portal: "naukri", url: NAUKRI, title: "Platform Engineer", company: "Krishna Cloud", location: "Bengaluru, Mysuru", salary: "10-15 Lacs P.A.", description: "Run Kubernetes.\n\nOwn Terraform.", via: "portal" });
  });
  it("portal selectors win over JSON-LD on the same page", () => {
    const ld = JSON.stringify({ "@type": "JobPosting", title: "LD title", hiringOrganization: { name: "LD Co" }, description: "LD text" });
    const c = captureFromSnapshot(snap(FOUNDIT, { jsonLd: [ld], fields: { title: ["SRE"], company: ["Tapti"], description: ["Page text"] } }), rules);
    expect([c.title, c.company, c.description, c.via]).toEqual(["SRE", "Tapti", "Page text", "portal"]);
  });
  it("falls back to JSON-LD for fields the portal page lacks", () => {
    const ld = JSON.stringify({ "@type": "JobPosting", title: "SRE II", hiringOrganization: "Narmada Logistics", jobLocation: { address: { addressLocality: "Bangalore", addressRegion: "Karnataka" } }, description: "<p>Keep things up.</p>" });
    const c = captureFromSnapshot(snap(INSTAHYRE, { jsonLd: [ld], fields: { title: ["SRE"] } }), rules);
    expect([c.title, c.company, c.location, c.description, c.via]).toEqual(["SRE", "Narmada Logistics", "Bangalore, Karnataka", "Keep things up.", "portal"]);
  });
  it("never uses the portal's own site name as the company", () => {
    const c = captureFromSnapshot(snap(NAUKRI, { ogSiteName: "Naukri.com", h1: "Platform Engineer" }), rules);
    expect(c.company).toBe("");
    expect(c.title).toBe("Platform Engineer");
    expect(c.via).toBe("page");
  });
  it("a portal search page is named but its selectors are not trusted", () => {
    const c = captureFromSnapshot(snap("https://www.naukri.com/java-jobs", { fields: { title: ["Ignored"] }, h1: "Java jobs" }), rules);
    expect([c.portal, c.title, c.company]).toEqual(["naukri", "Java jobs", ""]);
  });
  it.each(["Not Disclosed", "not disclosed", "Best in Industry", "Competitive", "As per company norms", "N/A", "-"])("salary %j is treated as missing", (text) => {
    expect(captureFromSnapshot(snap(NAUKRI, { fields: { title: ["X"], salary: [text] } }), rules).salary).toBeUndefined();
  });
  it("keeps salary ranges exactly as shown", () => {
    for (const text of ["₹ 8,00,000 - 14,00,000", "₹20L - ₹30L", "12-18 Lacs P.A.", "3.5-6 LPA"]) {
      expect(captureFromSnapshot(snap(NAUKRI, { fields: { title: ["X"], salary: [text] } }), rules).salary).toBe(text);
    }
  });
  it("uses the JSON-LD salary when the portal shows none", () => {
    const ld = JSON.stringify({ "@type": "JobPosting", title: "X", baseSalary: { currency: "INR", value: { minValue: 1500000, maxValue: 2000000, unitText: "YEAR" } } });
    expect(captureFromSnapshot(snap(NAUKRI, { jsonLd: [ld], fields: { title: ["X"], salary: ["Not Disclosed"] } }), rules).salary).toBe("INR 15,00,000–20,00,000 per year");
  });
  it("caps long values and strips the URL fragment", () => {
    const c = captureFromSnapshot(snap(`${NAUKRI}#apply`, { fields: { title: ["T".repeat(400)], company: ["C".repeat(400)], description: ["D".repeat(20000)] } }), rules);
    expect(c.url).toBe(NAUKRI);
    expect(c.title.length).toBe(CAPTURE_LIMITS.title);
    expect(c.company.length).toBe(CAPTURE_LIMITS.company);
    expect(c.description.length).toBe(CAPTURE_LIMITS.description);
    expect(c.title.endsWith("…")).toBe(true);
  });
  it("skips empty selector texts and squashes whitespace in one-line fields", () => {
    const c = captureFromSnapshot(snap(NAUKRI, { fields: { title: ["  ", "\n Senior   Engineer \n"], company: ["", "Krishna\nCloud"] } }), rules);
    expect([c.title, c.company]).toEqual(["Senior Engineer", "Krishna Cloud"]);
  });
  it("remote rules can retarget a portal (rules are data)", () => {
    const remote = mergeRules(rules, { schema: 1, version: "2026.12.02-1", issuedAt: "2026-12-02", atsHosts: [], atsMarkers: [], questionSynonyms: {}, portals: [{ portal: "naukri", hostPattern: "(^|\\.)naukri\\.com$", pathPattern: "^/jobs/view/" }] });
    expect(portalFor(NAUKRI, remote)).toBeUndefined();
    expect(portalFor("https://www.naukri.com/jobs/view/123", remote)?.portal).toBe("naukri");
  });
  it("an unknown portal name from remote rules is reported as other", () => {
    const remote = mergeRules(rules, { schema: 1, version: "2026.12.02-1", issuedAt: "2026-12-02", atsHosts: [], atsMarkers: [], questionSynonyms: {}, portals: [{ portal: "hirist", hostPattern: "(^|\\.)hirist\\.tech$", title: "h1" }] });
    expect(captureFromSnapshot(snap("https://www.hirist.tech/j/backend-1", { fields: { title: ["Backend"] } }), remote).portal).toBe("other");
  });
});

describe("captureFromSnapshot: career sites and plain pages", () => {
  it("company from og:site_name, then from the host name", () => {
    expect(captureFromSnapshot(snap("https://jobs.acme.example/1", { ogSiteName: "Acme Careers", h1: "Engineer" }), rules).company).toBe("Acme Careers");
    expect(captureFromSnapshot(snap("https://careers.godavari.example/1", { h1: "Engineer" }), rules).company).toBe("Godavari");
  });
  it("title: h1, then og:title, then document title", () => {
    expect(captureFromSnapshot(snap("https://x.example/1", { h1: "A", ogTitle: "B", docTitle: "C" }), rules).title).toBe("A");
    expect(captureFromSnapshot(snap("https://x.example/1", { ogTitle: "B", docTitle: "C" }), rules).title).toBe("B");
    expect(captureFromSnapshot(snap("https://x.example/1", { docTitle: "C" }), rules).title).toBe("C");
  });
  it("never invents a location or salary", () => {
    const c = captureFromSnapshot(snap("https://x.example/1", { h1: "A", mainText: "Text" }), rules);
    expect(c.location).toBe("");
    expect(c.salary).toBeUndefined();
    expect(c.via).toBe("page");
  });
  it("extractJobCapture accepts a snapshot and uses the given URL", () => {
    expect(extractJobCapture(snap("https://ignored.example/"), NAUKRI, rules).portal).toBe("naukri");
  });
});

describe("JSON-LD fixtures (parsed from the fixture HTML without a DOM)", () => {
  it("career site: Organization block skipped, two places, INR range, HTML description", () => {
    const p = postingFromJsonLd(jsonLdFromHtml(fixture("jsonld-career-site.html")))!;
    expect(p).toMatchObject({ title: "Site Reliability Engineer", company: "Taranga Works Pvt. Ltd.", locations: ["Hyderabad", "Bengaluru"], salary: "INR 18,00,000–26,00,000 per year", remote: false });
    expect(p.description).toBe("Keep our Kubernetes platform healthy.\n• Run incident reviews\n• Automate toil with Terraform & Python");
  });
  it("@graph + @type array + remote with applicant country + double-escaped description", () => {
    const p = postingFromJsonLd(jsonLdFromHtml(fixture("jsonld-graph.html")))!;
    expect(p).toMatchObject({ title: "Machine Learning Engineer – Ranking", company: "Kaveri Search Labs", locations: ["Remote (India)"], salary: "USD 4,500 per month", remote: true });
    expect(p.description).toBe("Train ranking models.\n• PyTorch");
  });
  it("broken first block, comment-wrapped second block with raw control characters", () => {
    const blocks = jsonLdFromHtml(fixture("jsonld-broken.html"));
    expect(blocks.length).toBe(2);
    expect(parseJsonLd(blocks[0])).toBeUndefined();
    expect(postingFromJsonLd(blocks)).toMatchObject({ title: "Product Designer", company: "Sabari Studio", locations: ["Ahmedabad, Gujarat"] });
  });
  it("Naukri page JSON-LD: country object, two places, INR range", () => {
    expect(postingFromJsonLd(jsonLdFromHtml(fixture("naukri-missing.html")))).toMatchObject({ company: "Vaigai Test Labs", locations: ["Kochi", "Coimbatore"], salary: "INR 6,00,000–9,00,000 per year" });
  });
  it("single place shows locality and region", () => {
    expect(postingFromJsonLd(jsonLdFromHtml(fixture("naukri-not-disclosed.html")))?.locations).toEqual(["Chennai, Tamil Nadu"]);
  });
  it("pages without JSON-LD have no posting", () => {
    expect(postingFromJsonLd(jsonLdFromHtml(fixture("plain-page.html")))).toBeUndefined();
    expect(jsonLdFromHtml(fixture("foundit-basic.html"))).toEqual([]);
  });
});

describe("JSON-LD helpers", () => {
  it("decodeEntities handles named, decimal and hex references and leaves unknown ones", () => {
    expect(decodeEntities("A &amp; B &#8377; &#x20B9; &ndash; &bogus; &#0;")).toBe("A & B ₹ ₹ – &bogus; &#0;");
  });
  it("htmlToText drops scripts/styles/comments and keeps list bullets", () => {
    expect(htmlToText("<style>p{}</style><script>x()</script><!-- c --><h2>Role</h2><ul><li>One</li><li>Two</li></ul>")).toBe("Role\n• One\n• Two");
  });
  it.each<[number, string, string]>([
    [1200000, "INR", "12,00,000"], [999, "INR", "999"], [12345678, "INR", "1,23,45,678"], [1200000, "USD", "1,200,000"], [52.5, "USD", "52.50"],
  ])("formatAmount(%d, %s) = %s", (n, cur, out) => {
    expect(formatAmount(n, cur)).toBe(out);
  });
  it.each<[unknown, string | undefined]>([
    [{ currency: "INR", value: { minValue: 800000, maxValue: 1200000, unitText: "YEAR" } }, "INR 8,00,000–12,00,000 per year"],
    [{ currency: "INR", value: 50000, unitText: "MONTH" }, "INR 50,000 per month"],
    [{ currency: "USD", value: { value: "45", unitText: "HOUR" } }, "USD 45 per hour"],
    [{ currency: "EUR", value: { minValue: 60000, maxValue: 60000 } }, "EUR 60,000"],
    [{ currency: "INR", value: { minValue: "not a number" } }, undefined],
    [{ currency: "INR" }, undefined],
    ["₹10-12 LPA", "₹10-12 LPA"],
    [undefined, undefined],
  ])("salaryOf(%j) = %j", (base, out) => {
    expect(salaryOf(base)).toBe(out);
  });
  it("findJobPosting looks through mainEntity and itemListElement but not forever", () => {
    expect(findJobPosting({ "@type": "WebPage", mainEntity: { "@type": "JobPosting", title: "A" } })?.title).toBe("A");
    expect(findJobPosting({ itemListElement: [{ item: { "@type": "JobPosting", title: "B" } }] })?.title).toBe("B");
    let deep: Record<string, unknown> = { "@type": "JobPosting", title: "C" };
    for (let i = 0; i < 10; i += 1) deep = { mainEntity: deep };
    expect(findJobPosting(deep)).toBeUndefined();
  });
  it("parseJsonLd accepts CDATA wrappers and a trailing semicolon, rejects empty input", () => {
    expect(parseJsonLd('//<![CDATA[\n{"a":1}\n//]]>')).toEqual({ a: 1 });
    expect(parseJsonLd('{"a":2};')).toEqual({ a: 2 });
    expect(parseJsonLd("   ")).toBeUndefined();
  });
  it("a posting without title and description is ignored", () => {
    expect(postingFromJsonLd([JSON.stringify({ "@type": "JobPosting", hiringOrganization: "X" })])).toBeUndefined();
  });
});
