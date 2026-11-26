// Page engine — Everything the extension draws on the page: the guide, field highlights, the status pill, field badges
// and the jump chip.
// All of it lives in our own fixed layers appended to <html>; nothing is inserted next to the site's fields.
import { chromeApi, state, pause, type StyleSnapshot } from "./core";
import { viewOf, isVisible, radioFirst, containerOf } from "./dom";
import { fileFront } from "./files";
import { badgeLabel, chipArrow, chipText, markLook, normalizeMarks } from "./marks";
import type { FieldMark } from "../features/journey/contracts";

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

// Badges (#7): small tags beside fields ("From your profile", "Please check", "Required · needs you"…), drawn in an
// overlay layer so the site's DOM under the field is never touched. One <span> per badge.
export type Badge = { mark: FieldMark; tag: HTMLSpanElement };
export let badges: Badge[] = [];
export let badgeLayer: HTMLDivElement | undefined;
export let badgeFrame = 0;
export function anchorOf(fieldId: string): HTMLElement | undefined {
  const field = state.fields.get(fieldId);
  if (!field) return undefined;
  const el = (field.kind === "radio" ? radioFirst(field).closest("fieldset, [role=radiogroup], div") : field.element) as HTMLElement | null;
  return el && el.isConnected ? (isVisible(el) ? el : containerOf(el) as HTMLElement) : undefined;
}
/** Puts a tag just above the right edge of its field (hidden while the field is in another document or not shown). */
function placeTag(tag: HTMLElement, fieldId: string) {
  const el = anchorOf(fieldId);
  if (!el || el.ownerDocument !== document) { tag.style.display = "none"; return; }
  const r = el.getBoundingClientRect();
  tag.style.display = r.width ? "block" : "none";
  tag.style.transform = `translate(${Math.max(2, r.right - tag.offsetWidth)}px, ${Math.max(2, r.top - 11)}px)`;
}
export function placeBadges() {
  badgeFrame = 0;
  for (const b of badges) placeTag(b.tag, b.mark.fieldId);
  placeChip();
}
export const schedulePlace = () => { if (!badgeFrame) badgeFrame = window.requestAnimationFrame(placeBadges); };
let listening = false;
function listen(on: boolean) {
  if (on === listening) return;
  listening = on;
  const method = on ? "addEventListener" : "removeEventListener";
  window[method]("scroll", schedulePlace, true);
  window[method]("resize", schedulePlace);
}

function overlayLayer(attr: "rjfBadges" | "rjfChip", z: string): HTMLDivElement {
  const layer = document.createElement("div");
  layer.dataset[attr] = "true";
  Object.assign(layer.style, { position: "fixed", inset: "0", pointerEvents: "none", zIndex: z, margin: "0", padding: "0" } satisfies Partial<CSSStyleDeclaration>);
  document.documentElement.appendChild(layer);
  return layer;
}

function styleTag(tag: HTMLElement, mark: Pick<FieldMark, "kind" | "source" | "confidence">) {
  const look = markLook(mark);
  Object.assign(tag.style, {
    position: "absolute", left: "0", top: "0", padding: "2px 8px", borderRadius: "999px", whiteSpace: "nowrap",
    font: "600 10.5px/1.4 system-ui, -apple-system, sans-serif", letterSpacing: "0", textTransform: "none",
    color: look.color, background: look.background, border: `1px ${look.borderStyle} ${look.border}`,
    boxShadow: "0 1px 2px rgba(0,0,0,.08)", transition: "none",
  } satisfies Partial<CSSStyleDeclaration>);
}

/** RJF_MARK_FIELDS: replaces the badges. Takes v0.11 ({fieldId, kind}) and v0.12 FieldMark items. Returns how many show. */
export function markFields(raw: unknown): number {
  clearMarks();
  const items = normalizeMarks(raw).filter((m) => state.fields.has(m.fieldId)); // stale or unknown ids: nothing to point at
  if (!items.length) return 0;
  badgeLayer = overlayLayer("rjfBadges", "2147483645");
  badgeLayer.setAttribute("aria-hidden", "true");
  for (const mark of items) {
    const tag = document.createElement("span");
    tag.textContent = badgeLabel(mark);
    tag.dataset.kind = mark.kind;
    if (mark.source) tag.dataset.source = mark.source;
    tag.dataset.field = mark.fieldId;
    styleTag(tag, mark);
    badgeLayer.appendChild(tag);
    badges.push({ mark, tag });
  }
  placeBadges();
  listen(true);
  return badges.length;
}
export function clearMarks() {
  badgeLayer?.remove(); badgeLayer = undefined; badges = [];
  if (!chip) listen(false);
}

// ---------- jump chip (#8): "↑ Notice period · 3 left", pinned on the page; a click takes the user to the field ----------

type Chip = { layer: HTMLDivElement; button: HTMLButtonElement; tag: HTMLSpanElement; fieldId: string; label: string; remaining: number; outlined?: { el: HTMLElement; before: StyleSnapshot } };
let chip: Chip | undefined;

const CHIP_OUTLINE = "#b4540a";

function focusTarget(fieldId: string): HTMLElement | undefined {
  const field = state.fields.get(fieldId);
  if (!field) return undefined;
  const el = (field.kind === "radio" ? radioFirst(field) : field.segments?.[0]?.el ?? field.element) as HTMLElement;
  return el.isConnected ? el : undefined;
}

function placeChip() {
  if (!chip) return;
  placeTag(chip.tag, chip.fieldId);
  const el = anchorOf(chip.fieldId);
  const r = el && el.ownerDocument === document ? el.getBoundingClientRect() : undefined;
  const text = chipText(chip.label, chip.remaining, r ? chipArrow(r.top, r.bottom, window.innerHeight) : "↑");
  if (chip.button.textContent !== text) chip.button.textContent = text;
}

/** Goes to the chip's field: scroll it into view and focus it (never opens a picker or presses anything). */
export function jumpToChip(): boolean {
  if (!chip) return false;
  const target = focusTarget(chip.fieldId);
  const anchor = anchorOf(chip.fieldId);
  if (!target || !anchor) return false;
  anchor.scrollIntoView({ block: "center", behavior: reduceMotion() ? "auto" : "smooth" });
  window.setTimeout(() => { try { target.focus({ preventScroll: true }); } catch { /* not focusable */ } schedulePlace(); }, reduceMotion() ? 0 : 320);
  return true;
}

/** RJF_JUMP_CHIP: shows (or moves) the chip and marks its field with an outline and a "Please check" tag. */
export function showJumpChip(fieldId: string, label: string, remaining: number): boolean {
  clearJumpChip();
  const anchor = anchorOf(fieldId);
  if (!anchor) return false;
  const layer = overlayLayer("rjfChip", "2147483646");
  const button = document.createElement("button");
  button.type = "button";
  button.dataset.rjfChipButton = "true";
  button.setAttribute("aria-label", `Go to “${label.slice(0, 80)}”${remaining >= 1 ? `, ${Math.floor(remaining)} left to look at` : ""}`);
  Object.assign(button.style, {
    position: "absolute", top: "14px", right: "14px", pointerEvents: "auto", cursor: "pointer", margin: "0",
    display: "inline-flex", alignItems: "center", gap: "6px", maxWidth: "min(420px, calc(100vw - 28px))",
    padding: "7px 14px", border: `1px solid ${CHIP_OUTLINE}`, borderRadius: "10px",
    font: "600 12.5px/1.3 system-ui, -apple-system, sans-serif", color: "#4a2306", background: "#fff7ec",
    boxShadow: "0 6px 18px rgba(74,35,6,.18)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis",
    transition: "none", textTransform: "none", letterSpacing: "0",
  } satisfies Partial<CSSStyleDeclaration>);
  button.addEventListener("click", (event) => { event.preventDefault(); event.stopPropagation(); jumpToChip(); });
  const tag = document.createElement("span");
  tag.dataset.rjfCheckTag = "true";
  tag.setAttribute("aria-hidden", "true");
  tag.textContent = badgeLabel({ kind: "check" });
  styleTag(tag, { kind: "check" });
  layer.append(button, tag);
  const before = snapshot(anchor);
  anchor.style.setProperty("outline", `2px dashed ${CHIP_OUTLINE}`, "important");
  anchor.style.setProperty("outline-offset", "3px", "important");
  chip = { layer, button, tag, fieldId, label, remaining, outlined: { el: anchor, before } };
  placeChip();
  listen(true);
  return true;
}

export function clearJumpChip() {
  const c = chip;
  chip = undefined;
  if (!c) return;
  c.layer.remove();
  if (c.outlined) { const { el, before } = c.outlined; el.style.outline = before.outline; el.style.outlineOffset = before.outlineOffset; }
  if (!badgeLayer) listen(false);
}
