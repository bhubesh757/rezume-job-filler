// ATS detection from the rules bundle (#17): parity with the v0.11 hard-coded tables, remote overrides, and the
// Keka / Darwinbox India ATS hosts. The legacy tables below are a frozen copy of engine/ats.ts before the move.
import { afterEach, describe, expect, it } from "vitest";
import type { AtsSystem } from "../features/bot/contracts";
import { ATS_MARKERS, atsMarkers, detectAts, type AtsInput } from "./ats";
import { activeRules, applyCachedRules, bundledRules, resetActiveRules, setActiveRules } from "./rules/active";
import { mergeRules } from "./rules/validate";

const LEGACY_HOSTS: Array<[AtsSystem, RegExp]> = [
  ["workday", /(^|\.)(myworkdayjobs|myworkday|myworkdaysite|workday)\.com$/],
  ["greenhouse", /(^|\.)greenhouse\.io$/],
  ["lever", /(^|\.)lever\.co$/],
  ["ashby", /(^|\.)ashbyhq\.com$/],
  ["smartrecruiters", /(^|\.)smartrecruiters\.com$/],
  ["icims", /(^|\.)icims\.com$/],
  ["successfactors", /(^|\.)(successfactors\.(com|eu)|sapsf\.(com|eu|cn)|jobs\.sap\.com)$/],
  ["taleo", /(^|\.)taleo\.net$/],
  ["oracle_hcm", /(^|\.)(oraclecloud\.com)$/],
  ["workable", /(^|\.)workable\.com$/],
  ["bamboohr", /(^|\.)bamboohr\.com$/],
  ["jobvite", /(^|\.)jobvite\.com$/],
  ["recruitee", /(^|\.)recruitee\.com$/],
  ["teamtailor", /(^|\.)teamtailor\.com$/],
  ["personio", /(^|\.)personio\.(de|com)$/],
  ["breezy", /(^|\.)breezy\.hr$/],
  ["rippling", /(^|\.)rippling(-ats)?\.com$/],
  ["eightfold", /(^|\.)eightfold\.ai$/],
  ["phenom", /(^|\.)phenompeople\.com$/],
  ["keka", /(^|\.)keka\.com$/],
  ["darwinbox", /(^|\.)darwinbox\.(in|com)$/],
  ["zoho_recruit", /(^|\.)(zohorecruit\.(com|in|eu|com\.au)|recruit\.zoho\.(com|in|eu))$/],
];

const LEGACY_MARKERS: Array<[AtsSystem, string]> = [
  ["workday", "[data-automation-id='jobPostingHeader'], [data-automation-id='applyManually'], [data-automation-id='bottom-navigation-next-button'], [data-automation-id='pageFooterNextButton'], [data-uxi-widget-type], [data-automation-id='wd-Popup']"],
  ["greenhouse", "#grnhse_app, iframe#grnhse_iframe, #application_form[action*='greenhouse'], [data-provides='greenhouse'], .application--form [class*='greenhouse']"],
  ["lever", ".lever-application-form, form[action*='lever.co'], .posting-apply [data-qa='btn-apply'], #lever-jobs-container, .postings-btn, .posting-headline, form.application-form, .application-question, .application-confirmation"],
  ["ashby", "#ashby_embed, [class*='ashby-application-form'], [class*='_ashby'], iframe[src*='ashbyhq.com']"],
  ["smartrecruiters", "oc-oneclick-form, spl-form-element, [class*='smartrecruiters'], iframe[src*='smartrecruiters.com']"],
  ["icims", "#icims_content_iframe, iframe[src*='icims.com'], [class*='iCIMS_']"],
  ["successfactors", "[id*='sfDialog'], [class*='sfDialog'], .jobApplyContainer[data-sf], [id^='__xmlview']"],
  ["taleo", "[id*='requisitionDescriptionInterface'], [id^='et-ef-content'], form[name='ftlform']"],
  ["oracle_hcm", "[data-qa='apply-flow'], .apply-flow, [class*='candidate-experience']"],
  ["workable", "[data-ui='application-form'], [data-ui='apply-button'], iframe[src*='workable.com']"],
  ["bamboohr", "[class*='BambooHR'], #BambooHR, iframe[src*='bamboohr.com']"],
  ["jobvite", "[class*='jv-'][class*='apply'], .jv-page, iframe[src*='jobvite.com']"],
  ["recruitee", "[class*='recruitee'], iframe[src*='recruitee.com']"],
  ["teamtailor", "[data-controller*='teamtailor'], meta[name='generator'][content*='Teamtailor']"],
  ["personio", "[class*='personio'], iframe[src*='personio']"],
  ["breezy", "[class*='breezy'], iframe[src*='breezy.hr']"],
  ["rippling", "[data-testid*='rippling'], iframe[src*='rippling']"],
  ["eightfold", "[class*='eightfold'], #pcs-body-container"],
  ["phenom", "[data-ph-at-id], [ph-tevent], [data-ph-id]"],
  ["keka", "[class*='keka'], iframe[src*='keka.com']"],
  ["darwinbox", "[class*='darwinbox'], iframe[src*='darwinbox']"],
  ["zoho_recruit", "[class*='zrsite'], iframe[src*='zohorecruit']"],
];

function legacyByHost(host: string): AtsSystem | undefined {
  const h = host.toLowerCase().replace(/\.$/, "");
  for (const [ats, re] of LEGACY_HOSTS) {
    if (!re.test(h)) continue;
    // oraclecloud.com hosts many products: only the candidate-experience pages are Oracle Recruiting.
    return ats;
  }
  return undefined;
}
function legacyDetect(input: AtsInput): { ats: AtsSystem; via: string } {
  const own = legacyByHost(input.host);
  if (own && !(own === "oracle_hcm" && input.path !== undefined && !/hcmui|candidateexperience|recruit/i.test(input.path))) return { ats: own, via: `host ${input.host}` };
  if (input.markers?.length) return { ats: input.markers[0], via: "page markers" };
  if (input.path && /[?&]gh_jid=/.test(input.path)) return { ats: "greenhouse", via: "gh_jid parameter" };
  for (const h of input.embedHosts ?? []) {
    const ats = legacyByHost(h);
    if (ats) return { ats, via: `embed ${h}` };
  }
  return { ats: "generic", via: "no fingerprint" };
}

afterEach(() => resetActiveRules());

const HOST_SAMPLES = [
  "acme.wd5.myworkdayjobs.com", "wd1.myworkdaysite.com", "acme.workday.com", "WWW.MYWORKDAY.COM.", "job-boards.greenhouse.io", "boards.greenhouse.io",
  "greenhouse.io.evil.test", "jobs.lever.co", "lever.com", "jobs.ashbyhq.com", "careers.smartrecruiters.com", "acme.icims.com", "career5.successfactors.eu",
  "jobs.sap.com", "performancemanager.sapsf.cn", "acme.taleo.net", "eeho.fa.us2.oraclecloud.com", "apply.workable.com", "acme.bamboohr.com",
  "jobs.jobvite.com", "acme.recruitee.com", "acme.teamtailor.com", "acme.jobs.personio.de", "acme.personio.com", "acme.breezy.hr", "ats.rippling.com",
  "app.rippling-ats.com", "acme.eightfold.ai", "acme.phenompeople.com", "acme.keka.com", "keka.com", "acme.darwinbox.in", "acme.darwinbox.com",
  "darwinbox.io", "acme.zohorecruit.in", "recruit.zoho.eu", "zohorecruit.com.au", "careers.acme.test", "localhost", "notkeka.com", "keka.com.evil.test",
];

describe("detectAts from the bundled rules matches v0.11 exactly", () => {
  it("the bundled markers equal the legacy ATS_MARKERS (same order)", () => {
    expect(ATS_MARKERS).toEqual(LEGACY_MARKERS);
    expect(atsMarkers()).toEqual(LEGACY_MARKERS);
  });
  it("the bundled host patterns are the legacy RegExp sources (same order)", () => {
    expect(bundledRules().atsHosts.map((h) => [h.system, h.pattern])).toEqual(LEGACY_HOSTS.map(([s, re]) => [s, re.source]));
  });
  it.each(HOST_SAMPLES)("page host %s", (host) => {
    expect(detectAts({ host })).toEqual(legacyDetect({ host }));
  });
  it.each(HOST_SAMPLES.slice(0, 20))("embedded host %s on a company site", (host) => {
    const input: AtsInput = { host: "careers.acme.test", embedHosts: ["cdn.acme.test", host] };
    expect(detectAts(input)).toEqual(legacyDetect(input));
  });
  const OTHER: Array<[string, AtsInput]> = [
    ["oracle candidate experience path", { host: "eeho.fa.us2.oraclecloud.com", path: "/hcmUI/CandidateExperience/en/sites/CX/job/1" }],
    ["oracle non-recruiting path falls through", { host: "eeho.fa.us2.oraclecloud.com", path: "/fscmUI/faces/Home", markers: ["workday"] }],
    ["markers beat embeds", { host: "careers.acme.test", markers: ["lever"], embedHosts: ["boards.greenhouse.io"] }],
    ["gh_jid parameter", { host: "careers.acme.test", path: "/careers?gh_jid=4242" }],
    ["nothing", { host: "careers.acme.test", path: "/jobs/1" }],
  ];
  it.each(OTHER)("%s", (_name, input) => {
    expect(detectAts(input)).toEqual(legacyDetect(input));
  });
});

describe("India ATS: Keka and Darwinbox", () => {
  it.each<[string, AtsSystem]>([
    ["acme.keka.com", "keka"], ["careers.keka.com", "keka"], ["acme.darwinbox.in", "darwinbox"], ["acme.darwinbox.com", "darwinbox"],
  ])("%s is %s by host", (host, ats) => {
    expect(detectAts({ host, path: "/careers/jobdetails/123" }).ats).toBe(ats);
  });
  it("a company career site embedding a Keka iframe is keka", () => {
    expect(detectAts({ host: "careers.acme.in", embedHosts: ["acme.keka.com"] })).toEqual({ ats: "keka", via: "embed acme.keka.com" });
  });
  it("Keka and Darwinbox have DOM markers for company-branded hosts", () => {
    expect(atsMarkers().find(([s]) => s === "keka")?.[1]).toContain("iframe[src*='keka.com']");
    expect(atsMarkers().find(([s]) => s === "darwinbox")?.[1]).toContain("iframe[src*='darwinbox']");
  });
  it("job portals are not ATS: Naukri, foundit and Instahyre stay generic", () => {
    for (const host of ["www.naukri.com", "www.foundit.in", "www.instahyre.com"]) expect(detectAts({ host }).ats).toBe("generic");
  });
});

describe("detectAts with remote rules applied", () => {
  it("a remote host pattern for a known system takes effect", () => {
    setActiveRules(mergeRules(bundledRules(), { ...bundledRules(), version: "2026.12.01-1", atsHosts: [{ system: "keka", pattern: "(^|\\.)keka\\.(com|in)$" }], atsMarkers: [], portals: [], questionSynonyms: {} }));
    expect(detectAts({ host: "acme.keka.in" }).ats).toBe("keka");
    expect(detectAts({ host: "jobs.lever.co" }).ats).toBe("lever");
  });
  it("remote entries for systems this build does not know are ignored", () => {
    setActiveRules(mergeRules(bundledRules(), { ...bundledRules(), version: "2026.12.01-1", atsHosts: [{ system: "futureats", pattern: "(^|\\.)future\\.test$" }], atsMarkers: [{ system: "futureats", selector: ".future" }], portals: [], questionSynonyms: {} }));
    expect(detectAts({ host: "x.future.test" }).ats).toBe("generic");
    expect(atsMarkers().some(([s]) => (s as string) === "futureats")).toBe(false);
  });
  it("remote markers replace that system's bundled markers", () => {
    applyCachedRules({ checkedAt: 1, bundle: { schema: 1, version: "2026.12.01-1", issuedAt: "2026-12-01", atsHosts: [], atsMarkers: [{ system: "darwinbox", selector: "[data-dbx-form]" }], portals: [], questionSynonyms: {} } });
    expect(atsMarkers().find(([s]) => s === "darwinbox")?.[1]).toBe("[data-dbx-form]");
    expect(ATS_MARKERS.find(([s]) => s === "darwinbox")?.[1]).not.toBe("[data-dbx-form]");
  });
  it("an invalid cached bundle keeps the bundled detection", () => {
    const applied = applyCachedRules({ checkedAt: 1, bundle: { schema: 1, version: "2026.12.01-1", issuedAt: "2026-12-01", atsHosts: [{ system: "lever", pattern: "(a+)+$" }], atsMarkers: [], portals: [], questionSynonyms: {} } });
    expect(applied.usedRemote).toBe(false);
    expect(activeRules()).toBe(bundledRules());
    expect(detectAts({ host: "jobs.lever.co" }).ats).toBe("lever");
  });
});
