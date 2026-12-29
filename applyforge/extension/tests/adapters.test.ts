import { describe, expect, it, beforeEach } from "vitest";
import { GreenhouseAdapter, LeverAdapter, WorkdayAdapter, IcimsAdapter, LinkedInAdapter, NaukriAdapter, GenericAdapter, type CompanyAdapter } from "../src/adapters";
import { CompanyAdapterRegistry } from "../src/core/CompanyAdapterRegistry";
import { setBody } from "./helpers";

const blank = () => document.implementation.createHTMLDocument("x");

interface Case { adapter: CompanyAdapter; url: string; markup: string; confirmation: string; next?: string; submit: string }
const CASES: Case[] = [
  { adapter: new GreenhouseAdapter(), url: "https://boards.greenhouse.io/example/jobs/123", markup: `<div id="grnhse_app"></div>`, confirmation: `<h1>Thank you for applying.</h1>`, submit: `<form id="application_form"><label for="first_name">First</label><input id="first_name"><label for="e">Email</label><input id="e"><button type="submit">Submit Application</button></form>` },
  { adapter: new LeverAdapter(), url: "https://jobs.lever.co/example/abc/apply", markup: `<div class="posting-headline"><h2>Engineer</h2></div>`, confirmation: `<h3>Application submitted!</h3>`, submit: `<form class="application-form"><input name="name" aria-label="Name"><input name="email" aria-label="Email"><button type="submit">Submit application</button></form>` },
  { adapter: new WorkdayAdapter(), url: "https://example.wd5.myworkdayjobs.com/en-US/careers/job/x/apply", markup: `<div data-automation-id="applyFlowPage"></div>`, confirmation: `<div data-automation-id="applicationSubmittedConfirmation">Done</div>`, next: `<button type="button" data-automation-id="bottom-navigation-next-button">Save and Continue</button>`, submit: `<button type="button" data-automation-id="bottom-navigation-next-button">Submit</button>` },
  { adapter: new IcimsAdapter(), url: "https://careers-example.icims.com/jobs/1/job", markup: `<div class="iCIMS_MainWrapper"></div>`, confirmation: `<p>Thank you for your application.</p>`, submit: `<form><input aria-label="First Name"><input aria-label="Last Name"><button type="submit">Submit</button></form>` },
  { adapter: new LinkedInAdapter(), url: "https://www.linkedin.com/jobs/view/1", markup: `<div class="jobs-easy-apply-modal" role="dialog"></div>`, confirmation: `<h2>Your application was sent to Example</h2>`, next: `<div class="jobs-easy-apply-modal" role="dialog"><input aria-label="Phone"><input aria-label="Email"><button type="button">Next</button></div>`, submit: `<div class="jobs-easy-apply-modal" role="dialog"><input aria-label="Phone"><button type="button">Submit application</button></div>` },
  { adapter: new NaukriAdapter(), url: "https://www.naukri.com/job-listings-x", markup: `<h1 class="styles_jd-header-title__x">Engineer</h1>`, confirmation: `<p>You have successfully applied</p>`, submit: `<form><input aria-label="Current CTC"><input aria-label="Notice period"><button type="submit">Submit</button></form>` },
];

beforeEach(() => setBody(""));

describe.each(CASES)("$adapter.platform adapter", ({ adapter, url, markup, confirmation, next, submit }) => {
  it("detects by URL", () => { expect(adapter.detect(url, blank())).toBe(true); });
  it("detects by markup on any host", () => { setBody(markup); expect(adapter.detect("http://localhost:8080/replica.html", document)).toBe(true); });
  it("does not claim an unrelated page", () => { setBody(`<h1>Recipes</h1>`); expect(adapter.detect("https://cooking.example.test/", document)).toBe(false); });
  it("recognises its confirmation", () => {
    setBody(`<form><input aria-label="x"></form>`);
    expect(adapter.confirmation(document)).toBe(false);
    setBody(confirmation);
    expect(adapter.confirmation(document)).toBe(true);
  });
  it("sees a CAPTCHA", () => {
    setBody(`<form><input></form>`);
    expect(adapter.captchaPresent(document)).toBe(false);
    for (const c of [`<div data-captcha></div>`, `<iframe src="https://captcha.example.test/x"></iframe>`, `<div class="g-recaptcha"></div>`, `<div class="h-captcha"></div>`]) {
      setBody(c);
      expect(adapter.captchaPresent(document)).toBe(true);
    }
  });
  it("finds the submit button", () => { setBody(submit); expect(adapter.submitButton(document)).not.toBeNull(); });
  if (next) it("finds Next and never returns a submit as Next", () => {
    setBody(next);
    expect(adapter.nextButton(document)).not.toBeNull();
    setBody(submit);
    expect(adapter.nextButton(document)).toBeNull();
  });
});

describe("adapter details", () => {
  it("ignores invisible reCAPTCHA badges", () => {
    setBody(`<div class="grecaptcha-badge"><div class="g-recaptcha"></div></div><div class="g-recaptcha" data-size="invisible"></div>`);
    expect(new GenericAdapter().captchaPresent(document)).toBe(false);
  });
  it("reads job info from JSON-LD", () => {
    setBody(`<script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"JobPosting","title":"Backend Engineer","hiringOrganization":{"name":"Example Corp"},"jobLocation":{"address":{"addressLocality":"Pune","addressCountry":"IN"}},"description":"<p>Build APIs</p>"}]}</script>`);
    expect(new GenericAdapter().jobInfo(document)).toMatchObject({ title: "Backend Engineer", company: "Example Corp", location: "Pune, IN", description: "Build APIs" });
  });
  it("survives broken JSON-LD", () => {
    setBody(`<script type="application/ld+json">{oops</script><h1>Data Engineer</h1>`);
    expect(new GenericAdapter().jobInfo(document).title).toBe("Data Engineer");
  });
  it("Workday job header and multi-step next", () => {
    setBody(`<h2 data-automation-id="jobPostingHeader">SRE II</h2><div data-automation-id="applyFlowPage"><button data-automation-id="bottom-navigation-next-button" disabled>Next</button></div>`);
    const wd = new WorkdayAdapter();
    expect(wd.jobInfo(document).title).toBe("SRE II");
    expect(wd.isApplicationForm(document)).toBe(true);
    expect(wd.nextButton(document)).toBeNull(); // disabled
  });
  it("LinkedIn form root is the modal; no modal means not a form", () => {
    setBody(`<input aria-label="search"><input aria-label="other">`);
    expect(new LinkedInAdapter().isApplicationForm(document)).toBe(false);
  });
  it("Greenhouse hint keys", () => { expect(new GreenhouseAdapter().fieldHints.first_name).toBe("first_name"); });
  it("Lever reads company from the logo alt", () => {
    setBody(`<div class="main-header-logo"><img alt="Example Labs"></div><div class="posting-headline"><h2>Engineer</h2></div>`);
    expect(new LeverAdapter().jobInfo(document)).toMatchObject({ title: "Engineer", company: "Example Labs" });
  });
  it("Naukri picks title and company", () => {
    setBody(`<h1 class="styles_jd-header-title__abc">ML Engineer</h1><div class="styles_jd-header-comp-name__x"><a>Example Analytics</a></div>`);
    expect(new NaukriAdapter().jobInfo(document)).toMatchObject({ title: "ML Engineer", company: "Example Analytics" });
  });
});

describe("CompanyAdapterRegistry", () => {
  const r = new CompanyAdapterRegistry();
  it("resolves by URL", () => {
    expect(r.resolve("https://boards.greenhouse.io/x/jobs/1", blank()).platform).toBe("greenhouse");
    expect(r.resolve("https://acme.wd1.myworkdayjobs.com/x", blank()).platform).toBe("workday");
    expect(r.resolve("https://www.naukri.com/job-listings-x", blank()).platform).toBe("naukri");
  });
  it("falls back to generic", () => { expect(r.resolve("https://careers.example.test/job/1", blank()).platform).toBe("generic"); });
  it("honours an af-platform marker on synthetic pages", () => {
    setBody("");
    document.head.innerHTML = `<meta name="af-platform" content="lever">`;
    expect(r.resolve("http://localhost/replica.html", document).platform).toBe("lever");
    document.head.innerHTML = "";
  });
  it("a throwing detector does not block the rest", () => {
    const bad = { ...new GenericAdapter(), platform: "icims" as const, detect: () => { throw new Error("boom"); } } as unknown as CompanyAdapter;
    const reg = new CompanyAdapterRegistry([bad, new LeverAdapter()]);
    expect(reg.resolve("https://jobs.lever.co/x", blank()).platform).toBe("lever");
  });
  it("lists platforms and finds by platform", () => {
    expect(r.platforms).toEqual(["workday", "lever", "greenhouse", "icims", "linkedin", "naukri", "generic"]);
    expect(r.byPlatform("generic")?.platform).toBe("generic");
  });
  it("register puts a custom adapter first", () => {
    const reg = new CompanyAdapterRegistry();
    const custom = new GenericAdapter();
    (custom as unknown as { platform: string }).platform = "icims";
    reg.register(custom);
    expect(reg.resolve("https://jobs.lever.co/x", blank())).toBe(custom);
  });
});
