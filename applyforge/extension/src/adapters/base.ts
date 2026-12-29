// Company adapter contract and shared behaviour (JSON-LD job data, generic confirmation text, CAPTCHA, submit button).
import type { FieldKey, JobInfo, Platform } from "../shared/types";
import { captchaPresent, findButton, isVisible, queryAllDeep, squash, visibleText } from "../core/dom";

export interface CompanyAdapter {
  readonly platform: Platform;
  /** Field hints keyed by a control's lowercased name / id / data-automation-id. */
  readonly fieldHints: Readonly<Record<string, FieldKey>>;
  /** Whether this adapter owns the page (its score reaches DETECT_THRESHOLD). */
  detect(url: string, doc: Document): boolean;
  /** How strongly this adapter owns the page: 0 = not at all; its own host scores HOST_SCORE plus its markers. */
  score?(url: string, doc: Document): number;
  /** Job details readable on the page (missing parts are empty strings). */
  jobInfo(doc: Document): JobInfo;
  /** True when an application form (or its first step) is on screen. */
  isApplicationForm(doc: Document): boolean;
  /** Where the form's fields live (e.g. the LinkedIn Easy Apply modal). */
  formRoot(doc: Document): ParentNode;
  /** The control that goes to the next step of a multi-step form (never a final submit). */
  nextButton(doc: Document): HTMLElement | null;
  /** The control that sends the application. Only SubmitGuard clicks it. */
  submitButton(doc: Document): HTMLElement | null;
  /** True when the page confirms the application was received. */
  confirmation(doc: Document): boolean;
  captchaPresent(doc: Document): boolean;
}

export const CONFIRMED = /thank(s| you) for (applying|your (application|interest|submission)|submitting)|application (has been |was )?(received|submitted|sent|complete)|we('ve| have) received your application|successfully (applied|submitted)|your application is (in|on its way)/i;
export const NEXT_TEXT = /^\s*(next|continue|save (and|&) continue|proceed|review)\b/i;
export const SUBMIT_TEXT = /^\s*(submit( (my )?application)?|apply( now)?|send application|finish)\s*$/i;

/** A page on the platform's own host. */
export const HOST_SCORE = 100;
/** Minimum score to own a page: the host, one strong marker, or a few medium ones. Weak markers alone never do. */
export const DETECT_THRESHOLD = 5;
/** [selector, weight]: strong markers (only this platform renders them) weigh 10, medium 5, generic ids 1-2. */
export type Marker = readonly [string, number];

export function hostOf(url: string): string {
  try { return new URL(url).hostname.toLowerCase(); } catch { return ""; }
}

/** The first JSON-LD JobPosting on the page (handles @graph and arrays). */
export function jsonLdJob(doc: Document): Record<string, unknown> | null {
  for (const script of Array.from(doc.querySelectorAll("script[type='application/ld+json']"))) {
    try {
      const data = JSON.parse(script.textContent ?? "") as unknown;
      const stack: unknown[] = [data];
      while (stack.length) {
        const node = stack.pop();
        if (Array.isArray(node)) { stack.push(...node); continue; }
        if (node && typeof node === "object") {
          const obj = node as Record<string, unknown>;
          const type = obj["@type"];
          if (type === "JobPosting" || (Array.isArray(type) && type.includes("JobPosting"))) return obj;
          if (obj["@graph"]) stack.push(obj["@graph"]);
        }
      }
    } catch { /* broken JSON-LD: ignore */ }
  }
  return null;
}

function ldLocation(job: Record<string, unknown>): string {
  const loc = job.jobLocation as unknown;
  const first = Array.isArray(loc) ? loc[0] : loc;
  const address = (first as { address?: Record<string, unknown> } | undefined)?.address;
  if (!address) return "";
  return [address.addressLocality, address.addressRegion, address.addressCountry].filter((x) => typeof x === "string" && x).join(", ");
}

function stripHtml(html: string): string {
  const div = document.createElement("div");
  div.innerHTML = html;
  return squash(div.textContent);
}

export const textOf = (doc: Document, selector: string): string => {
  const el = doc.querySelector(selector);
  return el ? squash(el.textContent) : "";
};
export const meta = (doc: Document, name: string): string =>
  squash(doc.querySelector(`meta[property='${name}'], meta[name='${name}']`)?.getAttribute("content"));

export function sameOriginFrames(doc: Document): Document[] {
  const out: Document[] = [];
  for (const frame of Array.from(doc.querySelectorAll("iframe"))) {
    try { const inner = frame.contentDocument; if (inner?.body) out.push(inner); } catch { /* cross-origin */ }
  }
  return out;
}

export abstract class BaseAdapter implements CompanyAdapter {
  abstract readonly platform: Platform;
  readonly fieldHints: Readonly<Record<string, FieldKey>> = {};
  /** The platform's own hostnames. */
  protected abstract readonly hosts: RegExp;
  /** Distinctive page markers with weights (see Marker). */
  protected abstract readonly markers: readonly Marker[];

  score(url: string, doc: Document): number {
    let total = this.hosts.test(hostOf(url)) ? HOST_SCORE : 0;
    const marked = doc.querySelector("meta[name='af-platform']")?.getAttribute("content")?.trim().toLowerCase();
    if (marked === this.platform) total += 50;
    for (const [selector, weight] of this.markers) {
      try { if (doc.querySelector(selector)) total += weight; } catch { /* selector unsupported here */ }
    }
    return total;
  }

  detect(url: string, doc: Document): boolean { return this.score(url, doc) >= DETECT_THRESHOLD; }

  /** Platform-specific selectors; JSON-LD and meta tags fill the gaps. */
  protected selectors: { title?: string; company?: string; location?: string; description?: string } = {};

  jobInfo(doc: Document, nested = false): JobInfo {
    const ld = jsonLdJob(doc);
    const s = this.selectors;
    const org = ld?.hiringOrganization as { name?: string } | undefined;
    const title = (s.title && textOf(doc, s.title)) || (typeof ld?.title === "string" ? ld.title : "") || meta(doc, "og:title") || textOf(doc, "h1");
    const company = (s.company && textOf(doc, s.company)) || squash(org?.name) || meta(doc, "og:site_name");
    const location = (s.location && textOf(doc, s.location)) || (ld ? ldLocation(ld) : "");
    const description = ((s.description && textOf(doc, s.description)) || (typeof ld?.description === "string" ? stripHtml(ld.description) : "") || meta(doc, "description")).slice(0, 20000);
    const info = { title: squash(title), company: squash(company), location: squash(location), description, url: doc.location?.href ?? "" };
    // Framed portals (iCIMS): the job may live in a same-origin iframe.
    if (!info.title && !nested) {
      for (const frame of Array.from(doc.querySelectorAll("iframe"))) {
        let inner: Document | null = null;
        try { inner = frame.contentDocument; } catch { inner = null; }
        if (!inner?.body) continue;
        const sub = this.jobInfo(inner, true);
        if (sub.title) return { ...sub, company: info.company || sub.company, url: info.url };
      }
    }
    return info;
  }

  formRoot(doc: Document): ParentNode { return doc; }

  isApplicationForm(doc: Document): boolean {
    const root = this.formRoot(doc);
    const sel = "input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=search]), textarea, select";
    const fields = root === doc ? queryAllDeep(sel, doc) : Array.from(root.querySelectorAll(sel));
    return fields.filter(isVisible).length >= 2 || fields.some((f) => (f as HTMLInputElement).type === "file");
  }

  nextButton(doc: Document): HTMLElement | null {
    const root = this.formRoot(doc);
    const btn = findButton(root instanceof Document ? root : doc, NEXT_TEXT, root);
    return btn && !SUBMIT_TEXT.test(squash(btn.textContent)) ? btn : null;
  }

  submitButton(doc: Document): HTMLElement | null {
    const root = this.formRoot(doc);
    const scope = root instanceof Document ? root : doc;
    const typed = Array.from(root.querySelectorAll<HTMLElement>("button[type=submit], input[type=submit]")).filter((b) => isVisible(b) && !(b as HTMLButtonElement).disabled);
    const byText = typed.find((b) => SUBMIT_TEXT.test(squash(b.textContent || (b as HTMLInputElement).value)));
    return byText ?? findButton(scope, SUBMIT_TEXT, root) ?? (typed.length === 1 ? typed[0] : null);
  }

  confirmation(doc: Document): boolean {
    const docs = [doc, ...sameOriginFrames(doc)];
    return docs.some((d) => Boolean(d.querySelector("[data-application-confirmation], [data-af-confirmation]")) || CONFIRMED.test(visibleText(d).slice(0, 20000)));
  }

  captchaPresent(doc: Document): boolean { return captchaPresent(doc); }
}
