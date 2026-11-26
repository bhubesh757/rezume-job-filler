// Job capture from India job portals (#21): Naukri, foundit, Instahyre by rules-data selectors, then schema.org
// JobPosting JSON-LD (most career sites), then the page itself. Two layers:
//   snapshotDocument(document, url, rules) – the only DOM access: reads texts for the portal's selectors, the
//                                            JSON-LD blocks and a few page headings. Never reads form values.
//   captureFromSnapshot(snapshot, rules)   – pure: decides the JobCapture.
// Runs in the page engine's top frame only, and only on sites the user has allowed (no new host permissions).
import type { JobCapture, JobPortal } from "../../features/journey/contracts";
import type { RulesData, RulesPortal } from "../rules/validate";
import { splitSelectorList } from "../rules/validate";
import { postingFromJsonLd, tidy } from "./jsonld";

export type PortalField = "title" | "company" | "location" | "salary" | "description";
const FIELDS: PortalField[] = ["title", "company", "location", "salary", "description"];

export interface PortalSnapshot {
  url: string;
  /** document.title */
  docTitle: string;
  h1?: string;
  ogTitle?: string;
  ogSiteName?: string;
  /** Raw <script type="application/ld+json"> bodies. */
  jsonLd: string[];
  /** Texts found by the matched portal's selectors (first selector in each list that finds text wins). */
  fields: Partial<Record<PortalField, string[]>>;
  /** The page block that reads most like a job posting (generic fallback). */
  mainText?: string;
}

export const CAPTURE_LIMITS = { title: 160, company: 120, location: 200, salary: 80, description: 8000 } as const;
const KNOWN_PORTALS: JobPortal[] = ["naukri", "foundit", "instahyre", "linkedin", "indeed"];

function safeRegExp(source: string | undefined): RegExp | undefined {
  if (!source) return undefined;
  try { return new RegExp(source); } catch { return undefined; }
}

function parseUrl(url: string): URL | undefined {
  try { return new URL(url); } catch { return undefined; }
}

/** The rules entry of the job portal whose host serves this URL (any page: search, home, posting), or undefined. */
export function portalOnHost(url: string, rules: Pick<RulesData, "portals">): RulesPortal | undefined {
  const u = parseUrl(url);
  if (!u || !/^https?:$/.test(u.protocol)) return undefined;
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  return rules.portals.find((p) => Boolean(safeRegExp(p.hostPattern)?.test(host)));
}

/** The portal entry when this URL is one of its job postings (host and, when given, path must match), or undefined. */
export function portalFor(url: string, rules: Pick<RulesData, "portals">): RulesPortal | undefined {
  const onHost = portalOnHost(url, rules);
  if (!onHost || onHost.pathPattern === undefined) return onHost;
  return safeRegExp(onHost.pathPattern)?.test(parseUrl(url)!.pathname) ? onHost : undefined;
}

const portalName = (p: RulesPortal | undefined): JobPortal => (p && (KNOWN_PORTALS as string[]).includes(p.portal) ? p.portal as JobPortal : "other");

const oneLine = (s: string) => tidy(s).replace(/\n+/g, " ");
const cap = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** Splits location texts ("Bengaluru, Hyderabad / Pune") into distinct places, in page order. */
export function splitLocations(texts: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const text of texts) {
    for (const raw of oneLine(text).split(/\s*(?:[,/|•·;]|\band\b|\+\d+\s*more\b)\s*/i)) {
      let place = raw.replace(/\s*\(\s*/g, " (").replace(/\s+\)/g, ")").trim();
      if (/^\(.*\)$/.test(place)) place = place.slice(1, -1).trim();
      if (!place || /^(locations?|job locations?|more)\s*:?$/i.test(place)) continue;
      const key = place.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(place);
    }
  }
  return out;
}

const NO_SALARY = /^(not disclosed|undisclosed|not specified|best in (the )?industry|competitive|as per (company )?(norms|standards|industry)|na|n\/a|-)$/i;

/** Pure: the JobCapture for a page snapshot. Never invents a value: empty strings when the page has none. */
export function captureFromSnapshot(snapshot: PortalSnapshot, rules: Pick<RulesData, "portals">): JobCapture {
  const portal = portalFor(snapshot.url, rules);
  // A portal page that is not a posting (search results, home): named, but its selectors do not apply.
  const site = portal ?? portalOnHost(snapshot.url, rules);
  const posting = postingFromJsonLd(snapshot.jsonLd ?? []);
  const first = (field: PortalField) => (snapshot.fields?.[field] ?? []).map(oneLine).find(Boolean) ?? "";
  const u = parseUrl(snapshot.url);
  const hostWord = (u?.hostname ?? "").replace(/^(www|careers|jobs|apply|boards)\./, "").split(".")[0] ?? "";

  const portalTitle = portal ? first("title") : "";
  const title = portalTitle || posting?.title || oneLine(snapshot.h1 ?? "") || oneLine(snapshot.ogTitle ?? "") || oneLine(snapshot.docTitle ?? "");
  // On a portal, og:site_name and the host name are the portal's, not the employer's.
  const company = site ? (portal ? first("company") : "") || posting?.company || ""
    : posting?.company || oneLine(snapshot.ogSiteName ?? "") || (hostWord ? hostWord[0].toUpperCase() + hostWord.slice(1) : "");
  const portalPlaces = portal ? splitLocations(snapshot.fields?.location ?? []) : [];
  const location = (portalPlaces.length ? portalPlaces : posting?.locations ?? []).join(", ");
  const portalSalary = portal ? first("salary") : "";
  const salary = [portalSalary, posting?.salary ?? ""].map((s) => s.replace(/\s+/g, " ").trim()).find((s) => s && !NO_SALARY.test(s));
  const portalDescription = portal ? (snapshot.fields?.description ?? []).map(tidy).filter(Boolean).join("\n\n") : "";
  const description = portalDescription || posting?.description || tidy(snapshot.mainText ?? "");

  const via: JobCapture["via"] = portalTitle || portalDescription ? "portal" : posting ? "json-ld" : "page";
  return {
    portal: portalName(site),
    url: snapshot.url.split("#")[0],
    title: cap(title, CAPTURE_LIMITS.title),
    company: cap(company, CAPTURE_LIMITS.company),
    location: cap(location, CAPTURE_LIMITS.location),
    description: cap(description, CAPTURE_LIMITS.description),
    ...(salary ? { salary: cap(salary, CAPTURE_LIMITS.salary) } : {}),
    via,
  };
}

// ---------- DOM layer ----------

const JOB_WORDS = /responsibilit|qualification|requirement|what you('|’)ll do|about the role|experience with|nice to have|you will|job description|key skills|role & responsibilities/gi;

function textOf(el: Element, rich: boolean): string {
  const h = el as HTMLElement;
  return (rich && typeof h.innerText === "string" ? h.innerText : el.textContent) ?? "";
}

/** Texts for a selector list: the first selector in the list that finds non-empty text wins (all of its matches). */
export function selectTexts(root: ParentNode, selectorList: string | undefined, rich = false, max = 20): string[] {
  if (!selectorList) return [];
  for (const selector of splitSelectorList(selectorList)) {
    let nodes: Element[];
    try { nodes = Array.from(root.querySelectorAll(selector)).slice(0, max); } catch { continue; }
    const texts = nodes.map((n) => textOf(n, rich).trim()).filter(Boolean);
    if (texts.length) return texts;
  }
  return [];
}

/** Reads what captureFromSnapshot needs from a document. */
export function snapshotDocument(doc: Document, url: string, rules: Pick<RulesData, "portals">): PortalSnapshot {
  const meta = (sel: string) => doc.querySelector<HTMLMetaElement>(sel)?.content?.trim() || undefined;
  const portal = portalFor(url, rules);
  const fields: Partial<Record<PortalField, string[]>> = {};
  if (portal) for (const f of FIELDS) { const t = selectTexts(doc, portal[f], f === "description", f === "location" ? 20 : 5); if (t.length) fields[f] = t; }
  let best: { text: string; score: number } | undefined;
  if (!fields.description) {
    for (const el of Array.from(doc.querySelectorAll("main, article, section, [class*=description i], [id*=description i], [class*=job i]")).slice(0, 200)) {
      const text = textOf(el, true);
      if (text.length < 400) continue;
      const score = (text.match(JOB_WORDS)?.length ?? 0) * 1000 - Math.abs(text.length - 6000) / 10;
      if (!best || score > best.score) best = { text, score };
    }
  }
  return {
    url,
    docTitle: doc.title ?? "",
    h1: doc.querySelector("h1")?.textContent?.trim() || undefined,
    ogTitle: meta('meta[property="og:title"]'),
    ogSiteName: meta('meta[property="og:site_name"]'),
    jsonLd: Array.from(doc.querySelectorAll('script[type="application/ld+json"]')).slice(0, 20).map((s) => s.textContent ?? ""),
    fields,
    mainText: best?.text.slice(0, 20000),
  };
}

const isDocument = (v: unknown): v is Document => Boolean(v) && typeof (v as Document).querySelectorAll === "function";

/** JobCapture for a document (page engine) or a snapshot (tests, other contexts). */
export function extractJobCapture(source: Document | PortalSnapshot, url: string, rules: Pick<RulesData, "portals">): JobCapture {
  const snapshot = isDocument(source) ? snapshotDocument(source, url, rules) : { ...source, url };
  return captureFromSnapshot(snapshot, rules);
}
