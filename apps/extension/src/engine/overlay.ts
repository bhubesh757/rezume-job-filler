// Page engine — Everything the extension draws on the page: the guide, field highlights, the status pill and field badges.
// All of it lives in our own fixed layers appended to <html>; nothing is inserted next to the site's fields.
import { chromeApi, state, pause, type StyleSnapshot } from "./core";
import { viewOf, isVisible, radioFirst, containerOf } from "./dom";
import { fileFront } from "./files";

// ---------- visual guide ("eye") ----------

export const reduceMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
export let guide: HTMLDivElement | undefined;

/** Position of an element in the top document's viewport, including same-origin iframe offsets. */
export function topRect(el: Element): DOMRect {
  const rect = el.getBoundingClientRect();
  let x = rect.left, y = rect.top;
  let view: Window | null = viewOf(el);
  while (view && view !== window && view.frameElement) {
    const frameRect = view.frameElement.getBoundingClientRect();
    x += frameRect.left; y += frameRect.top;
    view = view.parent;
  }
  return new DOMRect(x, y, rect.width, rect.height);
}

export function ensureGuide(): HTMLDivElement {
  if (guide?.isConnected) return guide;
  guide = document.createElement("div");
  guide.setAttribute("aria-hidden", "true");
  guide.dataset.rjfGuide = "true";
  guide.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>`;
  Object.assign(guide.style, {
    position: "fixed", left: "0px", top: "0px", width: "34px", height: "34px", zIndex: "2147483646", pointerEvents: "none",
    display: "grid", placeItems: "center", borderRadius: "50%", color: "#fff", background: "#176b57",
    boxShadow: "0 6px 18px rgba(23,107,87,.35), 0 0 0 4px rgba(23,107,87,.18)",
    transition: reduceMotion() ? "none" : "transform .32s cubic-bezier(.2,.8,.2,1), background .2s",
    transform: `translate(${window.innerWidth - 60}px, ${window.innerHeight - 60}px)`,
  } satisfies Partial<CSSStyleDeclaration>);
  document.documentElement.appendChild(guide);
  return guide;
}

export async function moveGuideTo(el: Element) {
  const g = ensureGuide();
  const r = topRect(el);
  const x = Math.max(4, Math.min(window.innerWidth - 38, r.left - 42));
  const y = Math.max(4, Math.min(window.innerHeight - 38, r.top + r.height / 2 - 17));
  g.style.background = "#176b57";
  g.style.transform = `translate(${x}px, ${y}px)`;
  await pause(reduceMotion() ? 30 : 340);
}

export function markGuide(ok: boolean) {
  if (!guide) return;
  guide.style.background = ok ? "#1e8a5a" : "#b4532e";
}

export function removeGuide() {
  const g = guide;
  guide = undefined;
  if (g) window.setTimeout(() => g.remove(), reduceMotion() ? 0 : 700);
}

/** Scrolls to a field, outlines it briefly and focuses it so the user can answer it. */
export function focusField(fieldId: string): boolean {
  const fileInput = state.fileInputs?.get(fieldId);
  if (fileInput) { // show the upload area; never open the file picker
    const front = fileInput.isConnected ? fileFront(fileInput) : undefined;
    if (!front) return false;
    front.scrollIntoView({ block: "center", behavior: reduceMotion() ? "auto" : "smooth" });
    const before = snapshot(front);
    front.style.setProperty("outline", "3px solid #b47d20", "important");
    front.style.setProperty("outline-offset", "3px", "important");
    window.setTimeout(() => { front.style.outline = before.outline; front.style.outlineOffset = before.outlineOffset; }, 2200);
    return true;
  }
  const field = state.fields.get(fieldId);
  const el = field ? (field.kind === "radio" ? radioFirst(field) : field.element) : undefined;
  if (!el?.isConnected) return false;
  el.scrollIntoView({ block: "center", behavior: reduceMotion() ? "auto" : "smooth" });
  const box = (field!.kind === "radio" ? el.closest("fieldset, [role=radiogroup], div") : el) as HTMLElement | null;
  if (box) {
    const before = snapshot(box);
    box.style.setProperty("outline", "3px solid #b47d20", "important");
    box.style.setProperty("outline-offset", "3px", "important");
    window.setTimeout(() => { box.style.outline = before.outline; box.style.outlineOffset = before.outlineOffset; }, 2200);
  }
  window.setTimeout(() => el.focus({ preventScroll: true }), reduceMotion() ? 0 : 350);
  return true;
}

// ---------- highlights ----------

export function snapshot(el: HTMLElement): StyleSnapshot { return { outline: el.style.outline, outlineOffset: el.style.outlineOffset, boxShadow: el.style.boxShadow }; }

export function clearHighlights() {
  for (const [id, original] of state.highlights) {
    const field = state.fields.get(id);
    const el = (field?.kind === "radio" ? radioFirst(field).closest("fieldset, [role=radiogroup], div") : field?.element) as HTMLElement | null | undefined;
    if (el) { el.style.outline = original.outline; el.style.outlineOffset = original.outlineOffset; el.style.boxShadow = original.boxShadow; }
  }
  state.highlights.clear();
}

export function highlight(items: Array<{ fieldId: string; confidence: number; selected: boolean }>) {
  clearHighlights();
  for (const item of items) {
    const field = state.fields.get(item.fieldId);
    const el = (field?.kind === "radio" ? radioFirst(field).closest("fieldset, [role=radiogroup], div") : field?.element) as HTMLElement | null | undefined;
    if (!el || !isVisible(el)) continue;
    state.highlights.set(item.fieldId, snapshot(el));
    const strong = item.confidence >= 0.9 && item.selected;
    el.style.setProperty("outline", `2px solid ${strong ? "#20735a" : "#b47d20"}`, "important");
    el.style.setProperty("outline-offset", "2px", "important");
    el.style.setProperty("box-shadow", `0 0 0 4px ${strong ? "rgba(32,115,90,.12)" : "rgba(180,125,32,.14)"}`, "important");
  }
}

export let pill: HTMLDivElement | undefined;
/** A small status pill at the bottom of the page while the extension works. "Stop" asks the panel to stop filling. */
export function showStatus(text: string, opts: { done?: number; total?: number; stoppable?: boolean; tone?: "work" | "you" | "ok" }) {
  if (window !== window.top) return;
  if (!pill?.isConnected) {
    pill = document.createElement("div");
    pill.dataset.rjfPill = "true";
    pill.setAttribute("role", "status");
    Object.assign(pill.style, {
      position: "fixed", left: "50%", bottom: "18px", transform: "translateX(-50%)", zIndex: "2147483646",
      display: "flex", alignItems: "center", gap: "10px", padding: "7px 8px 7px 14px", borderRadius: "999px",
      font: "600 12.5px/1.2 system-ui, -apple-system, sans-serif", color: "#fff", boxShadow: "0 8px 24px rgba(0,0,0,.22)",
    } satisfies Partial<CSSStyleDeclaration>);
    document.documentElement.appendChild(pill);
  }
  pill.style.background = opts.tone === "you" ? "#9a5b14" : opts.tone === "ok" ? "#1e6e4f" : "#173f36";
  pill.textContent = "";
  const label = document.createElement("span"); label.textContent = text; pill.appendChild(label);
  if (opts.total) {
    const bar = document.createElement("span");
    Object.assign(bar.style, { width: "64px", height: "5px", borderRadius: "3px", background: "rgba(255,255,255,.25)", overflow: "hidden", display: "inline-block" });
    const fillBar = document.createElement("i");
    Object.assign(fillBar.style, { display: "block", height: "100%", width: `${Math.round(((opts.done ?? 0) / opts.total) * 100)}%`, background: "#7ee0b5" });
    bar.appendChild(fillBar); pill.appendChild(bar);
  }
  if (opts.stoppable) {
    const stop = document.createElement("button");
    stop.type = "button"; stop.textContent = "Stop";
    Object.assign(stop.style, { font: "inherit", color: "#173f36", background: "#fff", border: "0", borderRadius: "999px", padding: "4px 10px", cursor: "pointer" });
    stop.addEventListener("click", (event) => {
      event.preventDefault(); event.stopPropagation();
      void (chromeApi?.runtime as { sendMessage?(m: Record<string, unknown>): Promise<unknown> } | undefined)?.sendMessage?.({ type: "RJF_STOP_REQUESTED" })?.catch(() => undefined);
      label.textContent = "Stopping…";
    });
    pill.appendChild(stop);
  } else {
    const close = document.createElement("button");
    close.type = "button"; close.textContent = "×"; close.setAttribute("aria-label", "Hide");
    Object.assign(close.style, { font: "inherit", color: "#fff", background: "transparent", border: "0", cursor: "pointer", padding: "0 6px" });
    close.addEventListener("click", (event) => { event.preventDefault(); event.stopPropagation(); hideStatus(); });
    pill.appendChild(close);
  }
}
export function hideStatus() { pill?.remove(); pill = undefined; }

// Badges: small tags beside fields ("Filled for you" / "Needs you"), drawn in an overlay so the site's DOM is untouched.
export type Badge = { fieldId: string; kind: "filled" | "needs"; tag: HTMLSpanElement };
export let badges: Badge[] = [];
export let badgeLayer: HTMLDivElement | undefined;
export let badgeFrame = 0;
export function anchorOf(fieldId: string): HTMLElement | undefined {
  const field = state.fields.get(fieldId);
  if (!field) return undefined;
  const el = (field.kind === "radio" ? radioFirst(field).closest("fieldset, [role=radiogroup], div") : field.element) as HTMLElement | null;
  return el && el.isConnected ? (isVisible(el) ? el : containerOf(el) as HTMLElement) : undefined;
}
export function placeBadges() {
  badgeFrame = 0;
  for (const b of badges) {
    const el = anchorOf(b.fieldId);
    if (!el || el.ownerDocument !== document) { b.tag.style.display = "none"; continue; }
    const r = el.getBoundingClientRect();
    b.tag.style.display = r.width ? "block" : "none";
    b.tag.style.transform = `translate(${Math.max(2, r.right - b.tag.offsetWidth)}px, ${Math.max(2, r.top - 11)}px)`;
  }
}
export const schedulePlace = () => { if (!badgeFrame) badgeFrame = window.requestAnimationFrame(placeBadges); };
export function markFields(items: Array<{ fieldId: string; kind: "filled" | "needs" }>) {
  clearMarks();
  if (!items.length) return;
  badgeLayer = document.createElement("div");
  badgeLayer.dataset.rjfBadges = "true";
  badgeLayer.setAttribute("aria-hidden", "true");
  Object.assign(badgeLayer.style, { position: "fixed", inset: "0", pointerEvents: "none", zIndex: "2147483645" } satisfies Partial<CSSStyleDeclaration>);
  document.documentElement.appendChild(badgeLayer);
  for (const item of items) {
    if (!state.fields.has(item.fieldId)) continue; // stale or unknown id: nothing to point at
    const tag = document.createElement("span");
    tag.textContent = item.kind === "filled" ? "✓ Filled for you" : "● Needs you";
    Object.assign(tag.style, {
      position: "absolute", left: "0", top: "0", padding: "2px 8px", borderRadius: "999px", whiteSpace: "nowrap",
      font: "600 10.5px/1.4 system-ui, -apple-system, sans-serif",
      color: item.kind === "filled" ? "#145c43" : "#8a4b0f", background: item.kind === "filled" ? "#dff5ea" : "#fdebd3",
      border: `1px solid ${item.kind === "filled" ? "#9fd8bd" : "#efc48d"}`,
    } satisfies Partial<CSSStyleDeclaration>);
    badgeLayer.appendChild(tag);
    badges.push({ ...item, tag });
  }
  placeBadges();
  window.addEventListener("scroll", schedulePlace, true);
  window.addEventListener("resize", schedulePlace);
}
export function clearMarks() {
  window.removeEventListener("scroll", schedulePlace, true);
  window.removeEventListener("resize", schedulePlace);
  badgeLayer?.remove(); badgeLayer = undefined; badges = [];
}
