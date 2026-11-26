// Applicant-tracking-system fingerprints. Pure: the page engine collects the inputs (host, embedded frame and
// script hosts, which marker selectors match) and this decides. No DOM access here. Page engine (content.js) only.
import type { AtsSystem } from "../features/bot/contracts";
import { activeRules, bundledRules } from "./rules/active";
import type { RulesData } from "./rules/validate";

/** Every system this build knows how to drive ("generic" excluded). Rules for other systems are ignored. */
const KNOWN_SYSTEMS: ReadonlySet<string> = new Set<AtsSystem>([
  "workday", "greenhouse", "lever", "ashby", "smartrecruiters", "icims", "successfactors", "taleo", "workable", "bamboohr",
  "jobvite", "recruitee", "teamtailor", "personio", "breezy", "rippling", "oracle_hcm", "eightfold", "phenom", "keka",
  "darwinbox", "zoho_recruit",
]);
const isKnown = (system: string): system is AtsSystem => KNOWN_SYSTEMS.has(system);

// Host patterns and DOM markers are rules data (src/rules/default-rules.json, optionally overlaid by validated
// remote rules: see ./rules/active.ts). Order matters: the first matching entry wins.
function compileHosts(rules: RulesData): Array<[AtsSystem, RegExp]> {
  const out: Array<[AtsSystem, RegExp]> = [];
  for (const { system, pattern } of rules.atsHosts) {
    if (!isKnown(system)) continue;
    try { out.push([system, new RegExp(pattern)]); } catch { /* validated already; never let one bad entry break detection */ }
  }
  return out;
}
const markersOf = (rules: RulesData): Array<[AtsSystem, string]> =>
  rules.atsMarkers.flatMap(({ system, selector }) => (isKnown(system) ? [[system, selector] as [AtsSystem, string]] : []));

let compiled: { rules: RulesData; hosts: Array<[AtsSystem, RegExp]>; markers: Array<[AtsSystem, string]> } | undefined;
function current() {
  const rules = activeRules();
  if (compiled?.rules !== rules) compiled = { rules, hosts: compileHosts(rules), markers: markersOf(rules) };
  return compiled;
}

/** DOM markers (CSS selectors) that identify a system on a company-branded host, from the bundled rules. Order: most specific first. */
export const ATS_MARKERS: Array<[AtsSystem, string]> = markersOf(bundledRules());

/** DOM markers from the rules in force (bundled, or bundled + remote). Prefer this over ATS_MARKERS. */
export function atsMarkers(): Array<[AtsSystem, string]> {
  return current().markers;
}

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
  for (const [ats, re] of current().hosts) {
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
