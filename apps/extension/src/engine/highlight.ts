// Page engine — job-description keyword highlights (#2), top frame only. Uses the CSS Custom Highlight API, so the
// page's DOM is never changed: we only register Ranges over its text and add one <style> of our own. Where the API
// is missing this is a no-op that says so ({ ok: false }).
import type { KeywordHighlightResult } from "../features/journey/contracts";
import { OUR_UI } from "./core";
import { isVisible } from "./dom";
import { findKeywordHits, keywordRegex, prepareTerms } from "./keywords";
import { descriptionBlock } from "./page";

export const HIGHLIGHT_MATCHED = "rjf-kw-matched";
export const HIGHLIGHT_MISSING = "rjf-kw-missing";

/** Text inside these is never highlighted: form controls, code, hidden/template content and our own overlay. */
const SKIP = `script, style, noscript, template, textarea, input, select, option, button, svg, math, iframe, [contenteditable=''], [contenteditable='true'], [aria-hidden='true'], ${OUR_UI}`;

type HighlightApi = { set(name: string, h: unknown): void; delete(name: string): boolean };
type HighlightCtor = new (...ranges: Range[]) => unknown;

function api(): { registry: HighlightApi; Highlight: HighlightCtor } | undefined {
  const registry = (globalThis.CSS as unknown as { highlights?: HighlightApi } | undefined)?.highlights;
  const Highlight = (globalThis as unknown as { Highlight?: HighlightCtor }).Highlight;
  return registry && typeof Highlight === "function" ? { registry, Highlight } : undefined;
}

function ensureStyle() {
  if (document.querySelector("style[data-rjf-kw-style]")) return;
  const style = document.createElement("style");
  style.dataset.rjfKwStyle = "true";
  // Our own colours: soft green for terms the résumé covers, amber with a dotted underline for gaps.
  style.textContent = `::highlight(${HIGHLIGHT_MATCHED}){background-color:rgba(52,168,110,.26);text-decoration:underline solid rgba(18,104,66,.8) 2px}`
    + `::highlight(${HIGHLIGHT_MISSING}){background-color:rgba(245,166,35,.30);text-decoration:underline dotted rgba(150,84,0,.95) 2px}`;
  (document.head ?? document.documentElement).appendChild(style);
}

/** The visible text nodes of the job description (or the page body when no posting block is found). */
function textNodes(root: Element): Text[] {
  const out: Text[] = [];
  const shown = new Map<Element, boolean>();
  const ok = (el: Element) => {
    let v = shown.get(el);
    if (v === undefined) { v = !el.closest(SKIP) && isVisible(el); shown.set(el, v); }
    return v;
  };
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n && out.length < 20000; n = walker.nextNode()) {
    const t = n as Text;
    if (t.data.trim() && t.parentElement && ok(t.parentElement)) out.push(t);
  }
  return out;
}

export function highlightKeywords(matched: unknown, missing: unknown): KeywordHighlightResult {
  clearKeywords();
  const hl = api();
  if (!hl || window !== window.top) return { ok: false, matchedHits: 0, missingHits: 0 };
  const terms = prepareTerms(matched, missing);
  const re = keywordRegex(terms);
  if (!re) return { ok: true, matchedHits: 0, missingHits: 0 };
  const root = descriptionBlock() ?? document.body;
  if (!root) return { ok: true, matchedHits: 0, missingHits: 0 };
  const ranges: Record<"matched" | "missing", Range[]> = { matched: [], missing: [] };
  for (const node of textNodes(root)) {
    for (const hit of findKeywordHits(node.data, terms, re)) {
      const range = document.createRange();
      range.setStart(node, hit.start);
      range.setEnd(node, hit.end);
      ranges[hit.group].push(range);
    }
  }
  ensureStyle();
  if (ranges.matched.length) hl.registry.set(HIGHLIGHT_MATCHED, new hl.Highlight(...ranges.matched));
  if (ranges.missing.length) hl.registry.set(HIGHLIGHT_MISSING, new hl.Highlight(...ranges.missing));
  return { ok: true, matchedHits: ranges.matched.length, missingHits: ranges.missing.length };
}

export function clearKeywords(): { ok: boolean } {
  const hl = api();
  hl?.registry.delete(HIGHLIGHT_MATCHED);
  hl?.registry.delete(HIGHLIGHT_MISSING);
  document.querySelector("style[data-rjf-kw-style]")?.remove();
  return { ok: true };
}
