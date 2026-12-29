// DOM helpers adapted from the owner's earlier extension engine (engine/dom.ts, engine/write.ts):
// roots across open shadow DOM and same-origin iframes, visibility, label resolution, native value setter,
// human-like pointer clicks and the "never click a submit control" check.

export type Realm = Window & typeof globalThis;

export const squash = (s: string | null | undefined): string => (s ?? "").replace(/\s+/g, " ").trim();
export const normalize = (s: string): string => squash(s).toLowerCase().normalize("NFKC").replace(/[’']/g, "").replace(/[^\p{L}\p{N} +.@-]/gu, " ").replace(/\s+/g, " ").trim();
export const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
export const tagOf = (el: Element): string => el.tagName.toUpperCase();

export const isInput = (el: Element): el is HTMLInputElement => tagOf(el) === "INPUT";
export const isSelect = (el: Element): el is HTMLSelectElement => tagOf(el) === "SELECT";
export const isTextarea = (el: Element): el is HTMLTextAreaElement => tagOf(el) === "TEXTAREA";
export const isControl = (el: Element): el is HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement => isInput(el) || isSelect(el) || isTextarea(el);

export function viewOf(el: Element): Realm {
  return (el.ownerDocument?.defaultView ?? window) as Realm;
}

/** jsdom (unit tests) has no layout: getClientRects() is always empty there, so rect checks are skipped. */
export function hasLayout(doc: Document = document): boolean {
  const ua = doc.defaultView?.navigator?.userAgent ?? "";
  return !/jsdom/i.test(ua);
}

/** Document, open shadow roots and same-origin iframes, recursively. Cross-origin frames are out of reach. */
export function roots(doc: Document = document): Array<Document | ShadowRoot> {
  const out: Array<Document | ShadowRoot> = [];
  const visit = (root: Document | ShadowRoot, depth: number) => {
    if (depth > 6) return;
    out.push(root);
    for (const el of Array.from(root.querySelectorAll("*"))) {
      if (el.shadowRoot) visit(el.shadowRoot, depth + 1);
      if (tagOf(el) === "IFRAME") {
        try {
          const inner = (el as HTMLIFrameElement).contentDocument;
          if (inner && inner.documentElement) visit(inner, depth + 1);
        } catch { /* cross-origin */ }
      }
    }
  };
  visit(doc, 0);
  return out;
}

/** querySelectorAll over every root (shadow DOM + same-origin frames). */
export function queryAllDeep<T extends Element = Element>(selector: string, doc: Document = document): T[] {
  return roots(doc).flatMap((r) => Array.from(r.querySelectorAll<T>(selector)));
}

export function isVisible(element: Element): boolean {
  if (!element.isConnected || (element as HTMLElement).hidden) return false;
  const view = viewOf(element);
  const style = view.getComputedStyle(element);
  if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") return false;
  if (element.closest("[hidden],[aria-hidden='true'],[inert]")) return false;
  // Walk up for display:none ancestors (jsdom's computed style does not inherit display).
  for (let node = element.parentElement; node; node = node.parentElement) {
    if (view.getComputedStyle(node).display === "none") return false;
  }
  if (!hasLayout(element.ownerDocument)) return true;
  return element.getClientRects().length > 0;
}

/** Text of an element without the text of controls nested inside it. */
export function ownText(node: Element): string {
  const clone = node.cloneNode(true) as Element;
  clone.querySelectorAll("select, option, input, textarea, button, script, style, [role=listbox]").forEach((n) => n.remove());
  return squash(clone.textContent);
}

export function byIdIn(el: Element, id: string): Element | null {
  const root = el.getRootNode() as Document | ShadowRoot;
  const found = (root as Document).getElementById?.(id) ?? root.querySelector?.(`#${cssEscape(id)}`) ?? null;
  return found ?? el.ownerDocument.getElementById(id);
}

export function cssEscape(value: string): string {
  const css = (globalThis as { CSS?: { escape?: (s: string) => string } }).CSS;
  if (css?.escape) return css.escape(value);
  return value.replace(/[^a-zA-Z0-9_-]/g, (c) => `\\${c}`);
}

/** Preceding visible text in the same container: the question for unlabeled fields. */
export function nearbyText(el: Element): string {
  let node: Element | null = el;
  for (let depth = 0; node && depth < 4; depth += 1) {
    const found: string[] = [];
    let sibling = node.previousElementSibling;
    while (sibling && found.length < 2) {
      if (sibling.matches("input, select, textarea, [role=combobox]") || sibling.querySelector("input, select, textarea, [role=combobox]")) break;
      if (!sibling.matches("button, script, style") && isVisible(sibling)) {
        const text = ownText(sibling);
        if (text && text.length <= 160) found.unshift(text);
      }
      sibling = sibling.previousElementSibling;
    }
    if (found.length) return found.join(" ");
    node = node.parentElement;
    if (node && node.matches("form, body")) break;
  }
  return "";
}

/** Section context (fieldset legend or nearest heading above). */
export function sectionFor(el: Element): string {
  const legend = el.closest("fieldset")?.querySelector("legend");
  if (legend) return ownText(legend).slice(0, 80);
  let node: Element | null = el.parentElement;
  for (let depth = 0; node && depth < 6; depth += 1, node = node.parentElement) {
    const heading = node.querySelector(":scope > h1, :scope > h2, :scope > h3, :scope > h4, :scope > [role=heading]");
    if (heading) return ownText(heading).slice(0, 80);
    if (node.matches("form, body")) break;
  }
  return "";
}

/** The human label of a control: <label for>, Workday formField block, aria-labelledby, aria-label, wrapping label, nearby text. */
export function labelOf(element: Element): string {
  const parts: string[] = [];
  const labelable = element as Element & { labels?: NodeListOf<HTMLLabelElement> | null };
  const labels = (isControl(element) || tagOf(element) === "BUTTON") && labelable.labels ? Array.from(labelable.labels) : [];
  for (const label of labels) parts.push(ownText(label));
  if (!labels.length) {
    const block = element.closest("[data-automation-id^='formField']");
    const blockLabel = block?.querySelector("label, legend, [data-automation-id='formLabel']");
    if (blockLabel && !blockLabel.contains(element)) { const text = ownText(blockLabel); if (text) parts.push(text); }
  }
  const labelledBy = element.getAttribute("aria-labelledby");
  if (labelledBy) for (const id of labelledBy.split(/\s+/).filter(Boolean)) { const node = byIdIn(element, id); if (node && node !== element) parts.push(ownText(node)); }
  const aria = element.getAttribute("aria-label");
  if (aria) parts.push(aria);
  const wrapping = element.closest("label");
  if (wrapping && !labels.includes(wrapping)) parts.push(ownText(wrapping));
  const first = squash(parts.find((p) => squash(p)) ?? "");
  return (first || nearbyText(element) || squash(element.getAttribute("placeholder")) || squash(element.getAttribute("title"))).slice(0, 200);
}

/** Question of a radio / checkbox group: legend, radiogroup label, or text before the group. */
export function groupQuestion(group: HTMLInputElement[]): string {
  const first = group[0];
  const legend = first.closest("fieldset")?.querySelector("legend");
  if (legend) return ownText(legend);
  const radiogroup = first.closest("[role=radiogroup], [role=group]");
  const labelledBy = radiogroup?.getAttribute("aria-labelledby");
  if (labelledBy) { const node = byIdIn(first, labelledBy); if (node) return ownText(node); }
  if (radiogroup?.getAttribute("aria-label")) return squash(radiogroup.getAttribute("aria-label"));
  const wdBlock = first.closest("[data-automation-id^='formField']")?.querySelector("label, legend");
  if (wdBlock && !group.some((g) => wdBlock.contains(g))) return ownText(wdBlock);
  let holder: Element | null = first.parentElement;
  while (holder && !group.every((g) => holder!.contains(g))) holder = holder.parentElement;
  return holder ? nearbyText(holder) || "" : "";
}

export function optionText(input: HTMLInputElement): string {
  return squash((input.labels?.[0] ? ownText(input.labels[0]) : "") || input.closest("label")?.textContent || input.getAttribute("aria-label") || input.value);
}

/** Sets a value the way a person typing would, so React/Vue controlled inputs keep it (native prototype setter). */
export function setNativeValue(element: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const view = viewOf(element);
  const proto = element instanceof view.HTMLTextAreaElement ? view.HTMLTextAreaElement.prototype : view.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  element.focus({ preventScroll: true });
  if (setter) setter.call(element, value); else element.value = value;
  element.dispatchEvent(new view.Event("input", { bubbles: true, composed: true }));
  element.dispatchEvent(new view.Event("change", { bubbles: true, composed: true }));
  blurElement(element);
}

/** A real blur when the element has focus; a page without system focus (background tab, headless) gets none, so send one. */
export function blurElement(element: HTMLElement): void {
  const view = viewOf(element);
  let blurred = false;
  const mark = () => { blurred = true; };
  element.addEventListener("blur", mark, { once: true });
  element.blur();
  element.removeEventListener("blur", mark);
  if (!blurred) {
    element.dispatchEvent(new view.FocusEvent("blur", { bubbles: false }));
    element.dispatchEvent(new view.FocusEvent("focusout", { bubbles: true }));
  }
}

/** Types into a searchable dropdown without blurring it (blur closes react-select style menus). */
export function typeInto(input: HTMLInputElement, text: string): void {
  const view = viewOf(input);
  if (input.ownerDocument.activeElement !== input) input.focus({ preventScroll: true });
  const setter = Object.getOwnPropertyDescriptor(view.HTMLInputElement.prototype, "value")?.set;
  if (setter) setter.call(input, text); else input.value = text;
  const InputEv = view.InputEvent ?? view.Event;
  input.dispatchEvent(new InputEv("input", { bubbles: true, composed: true, inputType: "insertText", data: text } as InputEventInit));
}

export const KEY_CODES = { ArrowDown: 40, ArrowUp: 38, Enter: 13, Escape: 27 } as const;
export function pressKey(el: Element, key: keyof typeof KEY_CODES): void {
  const view = viewOf(el);
  const init = { key, code: key, keyCode: KEY_CODES[key], which: KEY_CODES[key], bubbles: true, cancelable: true, composed: true };
  el.dispatchEvent(new view.KeyboardEvent("keydown", init));
  el.dispatchEvent(new view.KeyboardEvent("keyup", init));
}

const SUBMIT_WORDS = /^\s*(submit|apply|send|finish|complete|confirm)\b|\bsubmit (my )?application\b|\bsend application\b/i;

/** A control that would send the form: a submit button, image input, real link, or a button labelled Submit/Apply. */
export function isSubmitLike(el: Element): boolean {
  const control = el.closest("button, input[type=submit], input[type=image], a[href], [role=button]");
  if (!control) return false;
  if (control.getAttribute("aria-haspopup") === "listbox" || control.getAttribute("role") === "combobox") return false;
  if (tagOf(control) === "A") return !/^\s*(#|javascript:)/i.test(control.getAttribute("href") ?? "");
  if (tagOf(control) === "INPUT") return true;
  if (tagOf(control) === "BUTTON") {
    const button = control as HTMLButtonElement;
    if (button.type === "submit" && button.form !== null) return true;
  }
  const text = squash((control as HTMLElement).textContent || control.getAttribute("aria-label") || "");
  return SUBMIT_WORDS.test(text) || control.getAttribute("data-automation-id") === "bottom-navigation-submit-button";
}

/** Pointer + mouse events like a person's click, for widgets that listen to any of them. Refuses submit-like targets. */
export function pointerClick(target: HTMLElement, opts: { allowSubmit?: boolean } = {}): void {
  if (!opts.allowSubmit && isSubmitLike(target)) throw new Error("Refused to click a submit button or link.");
  const view = viewOf(target);
  const r = target.getBoundingClientRect();
  const base = { bubbles: true, cancelable: true, composed: true, button: 0, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
  const Pointer = (view.PointerEvent ?? view.MouseEvent) as typeof MouseEvent;
  target.dispatchEvent(new Pointer("pointerdown", { ...base, buttons: 1 }));
  target.dispatchEvent(new view.MouseEvent("mousedown", { ...base, buttons: 1 }));
  target.dispatchEvent(new Pointer("pointerup", base));
  target.dispatchEvent(new view.MouseEvent("mouseup", base));
  target.click();
}

export function visibleText(doc: Document): string {
  const body = doc.body;
  if (!body) return "";
  return squash((body as HTMLElement).innerText ?? body.textContent ?? "");
}

export const CAPTCHA_SELECTOR = "[data-captcha], iframe[src*=captcha], .g-recaptcha, .h-captcha, .cf-turnstile, #px-captcha";

/** CAPTCHA per CONTRACTS.md: [data-captcha], iframe[src*=captcha], .g-recaptcha, .h-captcha (plus Turnstile). Invisible badges excluded. */
export function captchaPresent(doc: Document): boolean {
  for (const el of queryAllDeep<HTMLElement>(CAPTCHA_SELECTOR, doc)) {
    if (el.closest(".grecaptcha-badge") || el.getAttribute("data-size") === "invisible") continue;
    if (tagOf(el) === "IFRAME" && /size=invisible/i.test(el.getAttribute("src") ?? "")) continue;
    if (!el.isConnected) continue;
    const style = viewOf(el).getComputedStyle(el);
    if (style.display === "none") continue;
    return true;
  }
  return false;
}

/** Finds a clickable control (button / input / role=button) whose text matches. */
export function findButton(doc: Document, pattern: RegExp, scope?: ParentNode): HTMLElement | null {
  const els = scope
    ? Array.from(scope.querySelectorAll<HTMLElement>("button, input[type=submit], input[type=button], [role=button]"))
    : queryAllDeep<HTMLElement>("button, input[type=submit], input[type=button], [role=button]", doc);
  for (const el of els) {
    const text = squash(el.textContent || (isInput(el) ? el.value : "") || el.getAttribute("aria-label") || "");
    if (pattern.test(text) && isVisible(el) && !(el as HTMLButtonElement).disabled) return el;
  }
  return null;
}
