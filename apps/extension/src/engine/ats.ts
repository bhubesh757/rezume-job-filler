// Applicant-tracking-system fingerprints. Pure: the page engine collects the inputs (host, embedded frame and
// script hosts, which marker selectors match) and this decides. No DOM access here.
import type { AtsSystem } from "../features/bot/contracts";

/** Host suffixes per system (matched against the page host and the hosts of embedded frames/scripts). */
const HOSTS: Array<[AtsSystem, RegExp]> = [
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

/** DOM markers (CSS selectors) that identify a system on a company-branded host. Order: most specific first. */
export const ATS_MARKERS: Array<[AtsSystem, string]> = [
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

export interface AtsInput {
  host: string;
  /** Hosts of visible iframes and of <script src> on the page. */
  embedHosts?: string[];
  /** Systems whose ATS_MARKERS selector matched something on the page. */
  markers?: AtsSystem[];
  /** Page URL path + query (some systems are recognisable by path only). */
  path?: string;
}

function byHost(host: string): AtsSystem | undefined {
  const h = host.toLowerCase().replace(/\.$/, "");
  for (const [ats, re] of HOSTS) {
    if (!re.test(h)) continue;
    // oraclecloud.com hosts many products: only the candidate-experience pages are Oracle Recruiting.
    return ats;
  }
  return undefined;
}

/** The system running this page: page host first, then markers, then embedded frames/scripts. */
export function detectAts(input: AtsInput): { ats: AtsSystem; via: string } {
  const own = byHost(input.host);
  if (own && !(own === "oracle_hcm" && input.path !== undefined && !/hcmui|candidateexperience|recruit/i.test(input.path))) return { ats: own, via: `host ${input.host}` };
  if (input.markers?.length) return { ats: input.markers[0], via: "page markers" };
  if (input.path && /[?&]gh_jid=/.test(input.path)) return { ats: "greenhouse", via: "gh_jid parameter" };
  for (const h of input.embedHosts ?? []) {
    const ats = byHost(h);
    if (ats) return { ats, via: `embed ${h}` };
  }
  return { ats: "generic", via: "no fingerprint" };
}
