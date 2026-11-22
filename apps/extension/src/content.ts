// Rezume Job Filler — page engine (content script).
// Injected only when the user scans, fills or undoes from the side panel (or Autopilot runs). It presses a submit
// control only for RJF_SUBMIT_PAGE, with a token armed by RJF_PAGE_MOMENT and its own re-checks (see submitPage);
// no other path clicks submit-like buttons. It presses Next/Continue only when asked (RJF_CONTINUE_PAGE), presses a job
// posting's Apply control only to OPEN the form when the user turned that on (RJF_OPEN_APPLICATION), and never
// sends page values anywhere except back to the panel.
// Bundled on its own as content.js (a classic script): import only modules no other entry imports.
import type { AttachResumeRequest, AttachResumeResult, FileFieldDescriptor } from "./features/library/types";
import { inferChoiceKey, norm as normChoice, pickOption, searchTerms, type ChoiceKey } from "./features/autofill/option-pick";
import { classifyApplyEntry, classifyNavButton, pickApplyEntry, type ApplyControl } from "./features/autofill/page-nav";
import type { ContinueResult, OpenApplicationResult, UserEdit } from "./features/autofill/contracts";
import type { AtsSystem, DeclarationKind, MomentResult, QuestionClass, SubmitResult } from "./features/bot/contracts";
import { classifyQuestion, pickDeclineOption } from "./engine/questions";
import { ATS_MARKERS, detectAts } from "./engine/ats";
import { classifyMoment, parseStep, type PageFeatures } from "./engine/moment";
import { judgeSubmit, type PageSnapshot } from "./engine/judge";
import { formatOf, parseDateValue, renderDate, segmentPart, segmentText, type DatePart } from "./engine/dates";
import { entryFieldKey, entryIndexOfHeading, isAddControl, isEntrySave, sectionOfHeading, type EntryValues, type RepeaterSection } from "./engine/repeaters";

type FieldKind = "text" | "textarea" | "select" | "radio" | "checkbox" | "combobox";

type Descriptor = {
  id: string;
  label: string;
  question: string;
  context: string;
  inputType: string;
  kind: FieldKind;
  required: boolean;
  autocomplete?: string;
  name?: string;
  placeholder?: string;
  options?: string[];
  maxLength?: number;
  hasValue: boolean;
  /** Autopilot safety class of the question (engine/questions.ts). */
  qclass?: QuestionClass;
  /** For checkboxes (and yes/no statements) that are declarations or opt-ins: which standing consent covers it. */
  declaration?: DeclarationKind;
  /** Segmented date inputs (inputType "date"): the segment order, e.g. "MM/YYYY". Fill with "YYYY-MM[-DD]". */
  dateFormat?: string;
  /** Multi-select prompt (Workday "How did you hear about us"): several values may be chosen, separated by ";". */
  multi?: boolean;
};

type Control = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
/** A field element: a native control, or an element-based combobox (e.g. div role="combobox"). */
type FieldEl = Control | HTMLElement;
type Segment = { part: DatePart; el: HTMLInputElement };
type Field = {
  kind: FieldKind; element: FieldEl; group?: HTMLInputElement[];
  /** Segmented date: the wrapper is `element`, these are its boxes in page order. */
  segments?: Segment[];
  /** Workday-style multi-select prompt: `element` is the search input, this is the widget container. */
  prompt?: HTMLElement;
  /** ARIA radio group (role=radiogroup of role=radio buttons, e.g. Ashby yes/no): `element` is the group. */
  aria?: HTMLElement[];
};
type StyleSnapshot = { outline: string; outlineOffset: string; boxShadow: string };
type OriginalValue = { value: string; filledValue: string; checkedId?: string; selectIndex?: number; checked?: boolean[] };
/** A file the extension attached, remembered so undo clears only what we set. */
type AttachedFile = { name: string; size: number; lastModified: number; previous: File[] };
type ContentState = {
  fields: Map<string, Field>;
  ids: WeakMap<Element, string>;
  originals: Map<string, OriginalValue>;
  highlights: Map<string, StyleSnapshot>;
  fileInputs?: Map<string, HTMLInputElement>;
  attached?: Map<string, AttachedFile>;
  nextId: number;
  installed: boolean;
  /** Build that created this state; a different build starts fresh. */
  build?: string;
};

interface ChromeContentApi {
  runtime: {
    onMessage: { addListener(listener: (message: Record<string, unknown>, sender: unknown, respond: (value: unknown) => void) => boolean | void): void };
  };
}

(function installAutofillContentScript() {
const chromeApi = (globalThis as typeof globalThis & { chrome?: ChromeContentApi }).chrome;
const BUILD = typeof __RJF_BUILD__ === "string" ? __RJF_BUILD__ : "dev";
const pageWindow = window as Window & { __rezumeAutofillState?: ContentState };
// State is shared across re-injections of the same build only. A copy left by an older build (or by a
// copy whose extension was reloaded, which the background clears) is replaced so a live listener exists.
const prior = pageWindow.__rezumeAutofillState;
const state: ContentState = prior && prior.build === BUILD ? prior : (pageWindow.__rezumeAutofillState = {
  fields: new Map(), ids: new WeakMap(), originals: new Map(), highlights: new Map(), nextId: 0, installed: false, build: BUILD,
});

// Sensitive, legal, demographic and consent questions are never scanned or filled. One-time / verification codes
// (OTP, 2FA/MFA, PIN, security codes) are never read, sent, saved or filled either.
const EXCLUDED = /password|passwd|passcode|\botp\b|one.?time.?(code|password|passcode|pin|token)|verification.?(code|pin|token)|verify.?code|confirmation.?code|auth(entication|orization)?.?code|access.?code|security.?(code|pin)|\b2fa\b|\bmfa\b|two.?(factor|step)|multi.?factor|\bpin\b(?!\s*-?code)|pin.?number|sms.?code|\btotp\b|\bssn\b|social.?security|national.?id|national.?insurance|aadhaa?r|\bpan\b.?(card|number)|passport|government.?id|tax.?id|credit.?card|card.?number|cvv|payment|bank.?account|routing.?number|iban|\brace\b|ethnic|gender|pronoun|sexual.?orientation|disabilit|veteran|military.?status|religio|date.?of.?birth|birth.?date|\bdob\b|\bage\b|marital|citizenship|visa|work.?(permit|authori[sz]ation)|authori[sz]ed to work|legally (authori[sz]ed|eligible)|sponsor(ship)?|criminal|convict|felony|background.?check|demographic|self.?identif|consent|captcha|recaptcha|hcaptcha|i (agree|accept|acknowledge|certify|confirm)|agree to|terms.?(and|&).?conditions|privacy.?policy|salary.?history|current.?(salary|compensation)|previous.?(salary|compensation)/i;
const BUTTONISH = new Set(["submit", "button", "reset", "image", "file", "hidden", "password", "range", "color"]);

const tag = (el: Element | null | undefined) => el?.tagName ?? "";
const isSelect = (el: Element | null | undefined): el is HTMLSelectElement => tag(el) === "SELECT";
const isTextarea = (el: Element | null | undefined): el is HTMLTextAreaElement => tag(el) === "TEXTAREA";
const isInput = (el: Element | null | undefined): el is HTMLInputElement => tag(el) === "INPUT";
const isControl = (el: Element | null | undefined): el is Control => isInput(el) || isSelect(el) || isTextarea(el);

// ---------- discovery ----------

/** Document, open shadow roots and same-origin iframes, recursively. Cross-origin frames run their own copy. */
function roots(): Array<Document | ShadowRoot> {
  const out: Array<Document | ShadowRoot> = [];
  const visit = (root: Document | ShadowRoot, depth: number) => {
    if (depth > 6) return;
    out.push(root);
    for (const el of Array.from(root.querySelectorAll("*"))) {
      if (el.shadowRoot) visit(el.shadowRoot, depth + 1);
      if (tag(el) === "IFRAME") {
        try {
          const doc = (el as HTMLIFrameElement).contentDocument;
          if (doc && doc.documentElement) visit(doc, depth + 1);
        } catch { /* cross-origin: handled by the frame's own injected script */ }
      }
    }
  };
  visit(document, 0);
  return out;
}

/** In a same-origin child frame the parent already scans us, so this copy stays idle. */
function scannedByParent(): boolean {
  try { return window !== window.top && window.frameElement !== null; } catch { return false; }
}

function viewOf(el: Element): Window { return el.ownerDocument.defaultView ?? window; }

function isVisible(element: Element): boolean {
  if (!element.isConnected || (element as HTMLElement).hidden) return false;
  const style = viewOf(element).getComputedStyle(element);
  if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") return false;
  if (element.closest("[hidden],[aria-hidden='true'],[inert]")) return false;
  return element.getClientRects().length > 0;
}

const squash = (text: string | null | undefined) => (text ?? "").replace(/\s+/g, " ").trim();

/** Text of a label/element without the text of controls nested inside it (e.g. a wrapped <select>'s options). */
function ownText(node: Element): string {
  const clone = node.cloneNode(true) as Element;
  clone.querySelectorAll("select, option, input, textarea, button, script, style, [role=listbox]").forEach((n) => n.remove());
  return squash(clone.textContent);
}

function byIdIn(el: Element, id: string): Element | null {
  const root = el.getRootNode() as Document | ShadowRoot;
  return (root as Document).getElementById?.(id) ?? root.querySelector?.(`#${CSS.escape(id)}`) ?? null;
}

/** Preceding visible text in the same container (up to two blocks, stopping at the previous field) — the question for unlabeled fields. */
function nearbyText(el: Element): string {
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
    if (found.length) return found.join(" · ");
    // Table layouts: the question sits in the previous cell.
    if (node.parentElement?.tagName === "TD" || node.tagName === "TD") {
      const cell = (node.tagName === "TD" ? node : node.parentElement)!.previousElementSibling;
      const text = cell ? ownText(cell) : "";
      if (text) return text;
    }
    node = node.parentElement;
    if (node && node.matches("form, body")) break;
  }
  return "";
}

/** Section context (fieldset legend or nearest heading above) — e.g. "References", "Education". */
function contextFor(el: Element): string {
  const legend = el.closest("fieldset")?.querySelector("legend");
  if (legend) return ownText(legend).slice(0, 80);
  const container = el.closest("section, [role=group], [role=region], div");
  const heading = container?.querySelector("h1, h2, h3, h4, [role=heading]");
  return heading ? ownText(heading).slice(0, 80) : "";
}

function labelFor(element: FieldEl): { label: string; question: string } {
  const parts: string[] = [];
  // Native labels (also on <button>, which Workday uses for dropdowns: <label for> → <button aria-haspopup=listbox>).
  const labelable = element as Element & { labels?: NodeListOf<HTMLLabelElement> | null };
  const labels = (isControl(element) || tag(element) === "BUTTON") && labelable.labels ? Array.from(labelable.labels) : [];
  for (const label of labels) parts.push(ownText(label));
  // Workday: each question sits in a [data-automation-id^=formField] block whose <label> is the question.
  if (!labels.length) {
    const block = element.closest("[data-automation-id^='formField']");
    const blockLabel = block?.querySelector("label, legend, [data-automation-id='formLabel'], [data-automation-id='richText']");
    if (blockLabel && !blockLabel.contains(element)) { const text = ownText(blockLabel); if (text) parts.push(text); }
  }
  const labelledBy = element.getAttribute("aria-labelledby");
  if (labelledBy) for (const id of labelledBy.split(/\s+/)) { const node = byIdIn(element, id); if (node && node !== element) parts.push(ownText(node)); }
  const aria = element.getAttribute("aria-label");
  if (aria) parts.push(aria);
  const wrapping = element.closest("label");
  if (wrapping && !labels.includes(wrapping)) parts.push(ownText(wrapping));
  const question = squash(parts.find(Boolean) ?? "") || nearbyText(element) || squash(element.getAttribute("placeholder")) || squash(element.getAttribute("title"));
  const signals = [question, ...parts, element.getAttribute("placeholder"), element.getAttribute("name"), element.id, element.getAttribute("title")]
    .map(squash).filter(Boolean);
  return { label: [...new Set(signals)].join(" · ").slice(0, 300), question: question.slice(0, 200) };
}

function groupQuestion(group: HTMLInputElement[]): string {
  const first = group[0];
  const fieldset = first.closest("fieldset");
  const legend = fieldset?.querySelector("legend");
  if (legend) return ownText(legend);
  const radiogroup = first.closest("[role=radiogroup]");
  const labelledBy = radiogroup?.getAttribute("aria-labelledby");
  if (labelledBy) { const node = byIdIn(first, labelledBy); if (node) return ownText(node); }
  if (radiogroup?.getAttribute("aria-label")) return squash(radiogroup.getAttribute("aria-label"));
  // Walk up to the element that holds the whole group, then read the text before it.
  let holder: Element | null = first.parentElement;
  while (holder && !group.every((g) => holder!.contains(g))) holder = holder.parentElement;
  return holder ? (nearbyText(group.every((g) => holder!.contains(g)) ? holder.firstElementChild ?? holder : holder) || ownText(holder).slice(0, 120)) : "";
}

function optionText(input: HTMLInputElement): string {
  return squash((input.labels?.[0] ? ownText(input.labels[0]) : "") || input.closest("label")?.textContent || input.getAttribute("aria-label") || input.value);
}

function excluded(signal: string): boolean { return EXCLUDED.test(signal); }

// Radio groups are native radios (field.group) or ARIA radios (field.aria); these read both.
const ariaChecked = (el: Element) => el.getAttribute("aria-checked") === "true";
const ariaOptionText = (el: Element) => squash(el.getAttribute("aria-label") || el.textContent);
function radioFirst(field: Field): HTMLElement { return field.aria ? field.element as HTMLElement : field.group![0]; }
function radioQuestion(field: Field): string { return field.aria ? labelFor(field.element).question : groupQuestion(field.group!); }
function radioChecked(field: Field): string {
  if (field.aria) { const c = field.aria.find(ariaChecked); return c ? ariaOptionText(c) : ""; }
  const checked = field.group!.find((g) => g.checked); return checked ? optionText(checked) : "";
}
const radioTexts = (field: Field) => (field.aria ? field.aria.map(ariaOptionText) : field.group!.map(optionText));
const radioRequired = (field: Field) => (field.aria ? field.element.getAttribute("aria-required") === "true" : field.group!.some((g) => g.required));

function fieldId(el: Element): string {
  const existing = state.ids.get(el);
  if (existing) return existing;
  const id = `rjf-${++state.nextId}`;
  state.ids.set(el, id);
  return id;
}

function comboboxOptions(input: FieldEl): string[] {
  const listId = (input.getAttribute("aria-controls") || input.getAttribute("aria-owns") || "").split(/\s+/)[0];
  const list = listId ? byIdIn(input, listId) : null;
  return list ? Array.from(list.querySelectorAll("[role=option]")).filter((o) => o.getAttribute("aria-disabled") !== "true")
    .map(optionLabel).filter(Boolean).slice(0, 120) : [];
}

/**
 * The label of a dropdown option as a person reads it: aria-label, else (when the option shows a label line
 * plus secondary text such as a stored code, "United States" over "US · +1") its first text block, else its text.
 */
function optionLabel(option: Element): string {
  const aria = squash(option.getAttribute("aria-label"));
  if (aria) return aria;
  const ownText = Array.from(option.childNodes).some((n) => n.nodeType === 3 && squash(n.textContent));
  const parts = Array.from(option.children).map((c) => squash(c.textContent)).filter(Boolean);
  return !ownText && parts.length >= 2 ? parts[0] : squash(option.textContent);
}

/** Prompt text a dropdown shows while nothing is chosen ("Select One", "-- select --", "Choose…"). */
function isPromptText(text: string): boolean {
  const t = squash(text);
  return !t || (t.length <= 40 && /^[-–—\s]*(select|choose|pick|please (select|choose)|none selected|no selection)\b/i.test(t));
}

/** The largest ancestor (up to 5 levels) that holds this control and no other form control: a custom select's wrapper. */
function containerOf(el: Element): Element {
  let node = el;
  for (let depth = 0; depth < 5; depth += 1) {
    const parent = node.parentElement;
    if (!parent || parent.matches("form, body, html, fieldset")) break;
    const others = Array.from(parent.querySelectorAll("input:not([type=hidden]), select, textarea, [role=combobox], button[aria-haspopup]"))
      .some((x) => x !== el && !el.contains(x) && !x.contains(el));
    if (others) break;
    node = parent;
  }
  return node;
}

const SINGLE_VALUE = "[class*='singleValue'], [class*='single-value'], [class*='single_value'], [class*='selectedValue'], [class*='selected-value']";

/** What a field shows as its value; for dropdowns that is the chosen option (react-select single value, button text…). */
function shownValue(el: FieldEl): string {
  if (isSelect(el)) return el.selectedIndex >= 0 ? squash(el.options[el.selectedIndex]?.text) : "";
  if (isInput(el) || isTextarea(el)) {
    if (el.getAttribute("role") !== "combobox" && el.getAttribute("aria-autocomplete") !== "list") return el.value;
    const single = Array.from(containerOf(el).querySelectorAll(SINGLE_VALUE)).find((n) => !n.contains(el) && isVisible(n));
    return (single ? squash(single.textContent) : "") || el.value;
  }
  const text = squash(el.textContent);
  return isPromptText(text) ? "" : text;
}

// ---------- writing values ----------

const pause = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));
const normalize = (value: string) => value.normalize("NFKC").toLocaleLowerCase().replace(/\s+/g, " ").trim();
const CHOICE_KEYS: ChoiceKey[] = ["country", "region", "degree", "yearsExperience"];
type Realm = Window & typeof globalThis;

/** Sets a value the way a person typing would, so framework-controlled inputs keep it. */
function setNativeValue(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const view = viewOf(element) as Realm;
  const proto = element instanceof view.HTMLTextAreaElement ? view.HTMLTextAreaElement.prototype : view.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  element.focus({ preventScroll: true });
  if (setter) setter.call(element, value); else element.value = value;
  element.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
  element.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
  element.dispatchEvent(new Event("blur", { bubbles: false }));
  element.blur();
}

/** Types into a searchable dropdown WITHOUT blurring it (blur closes react-select style menus and clears the search). */
function typeInto(input: HTMLInputElement, text: string) {
  const view = viewOf(input) as Realm;
  if (input.ownerDocument.activeElement !== input) input.focus({ preventScroll: true });
  const setter = Object.getOwnPropertyDescriptor(view.HTMLInputElement.prototype, "value")?.set;
  if (setter) setter.call(input, text); else input.value = text;
  input.dispatchEvent(new view.InputEvent("input", { bubbles: true, composed: true, inputType: "insertText", data: text }));
}

const KEY_CODES = { ArrowDown: 40, ArrowUp: 38, Enter: 13, Escape: 27 } as const;
function press(el: Element, key: keyof typeof KEY_CODES) {
  const view = viewOf(el) as Realm;
  const init = { key, code: key, keyCode: KEY_CODES[key], which: KEY_CODES[key], bubbles: true, cancelable: true, composed: true };
  el.dispatchEvent(new view.KeyboardEvent("keydown", init));
  el.dispatchEvent(new view.KeyboardEvent("keyup", init));
}

/** Submit buttons, image inputs and real links are never clicked. */
function isSubmitLike(el: Element): boolean {
  const control = el.closest("button, input[type=submit], input[type=image], a[href]");
  if (!control) return false;
  if (tag(control) === "A") return !/^\s*(#|javascript:)/i.test(control.getAttribute("href") ?? "");
  if (tag(control) === "INPUT") return true;
  const button = control as HTMLButtonElement;
  return button.type === "submit" && button.form !== null;
}

/** A mouse click as a person makes it (pointer + mouse events), for widgets that listen to any of them. */
function pointerClick(target: HTMLElement) {
  if (isSubmitLike(target)) throw new Error("Refused to click a submit button or link.");
  const view = viewOf(target) as Realm;
  const r = target.getBoundingClientRect();
  const base = { bubbles: true, cancelable: true, composed: true, view, button: 0, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
  const Pointer = view.PointerEvent ?? view.MouseEvent;
  target.dispatchEvent(new Pointer("pointerdown", { ...base, buttons: 1, pointerType: "mouse", isPrimary: true }));
  target.dispatchEvent(new view.MouseEvent("mousedown", { ...base, buttons: 1 }));
  target.dispatchEvent(new Pointer("pointerup", { ...base, pointerType: "mouse", isPrimary: true }));
  target.dispatchEvent(new view.MouseEvent("mouseup", base));
  target.dispatchEvent(new view.MouseEvent("click", base));
}

/** Short field name for messages ("Country"). */
function fieldName(el: Element): string {
  return (labelFor(el as FieldEl).question.replace(/\s*\*\s*$/, "") || "this dropdown").slice(0, 60);
}

function selectOption(select: HTMLSelectElement, value: string, key?: ChoiceKey): { index: number; text: string } {
  const all = Array.from(select.options);
  const usable = all.map((_, i) => i).filter((i) => !all[i].disabled && !(all[i].parentElement as HTMLOptGroupElement | null)?.disabled);
  const raw = value.trim();
  // Duplicate labels: prefer the one whose value matches exactly, else the first enabled one.
  const first = (hits: number[]) => hits.find((i) => all[i].value === raw) ?? hits[0];
  let index = first(usable.filter((i) => squash(all[i].text) === raw || all[i].value === raw));
  if (index === undefined) {
    const n = normChoice(raw);
    index = first(usable.filter((i) => normChoice(all[i].text) === n || normChoice(all[i].value) === n));
  }
  if (index === undefined) {
    const real = usable.filter((i) => all[i].value !== "");
    const pick = pickOption(real.map((i) => squash(all[i].text)), raw, key);
    if (pick && "ambiguous" in pick) throw new Error(`Several choices match “${raw}” (${pick.ambiguous.join(", ")}) — choose the right one yourself.`);
    if (pick) index = real[pick.index];
  }
  if (index === undefined) throw new Error(`None of the choices match “${raw}” — choose it yourself.`);
  if (select.selectedIndex !== index) {
    select.selectedIndex = index;
    select.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    select.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
  }
  return { index, text: squash(all[index].text) };
}

// ----- custom dropdowns (ARIA combobox, react-select, listbox buttons with portal menus) -----

function menuRoots(el: Element): Array<Document | ShadowRoot> {
  const own = el.getRootNode() as Document | ShadowRoot;
  return own === el.ownerDocument ? [own] : [own, el.ownerDocument];
}
function visibleListboxes(el: Element): HTMLElement[] {
  return menuRoots(el).flatMap((root) => Array.from(root.querySelectorAll<HTMLElement>("[role=listbox]"))).filter(isVisible);
}
const optionsIn = (scope: ParentNode) => Array.from(scope.querySelectorAll<HTMLElement>("[role=option]")).filter(isVisible);
const enabledOption = (o: HTMLElement) => o.getAttribute("aria-disabled") !== "true" && !o.hasAttribute("disabled") && !o.closest("[role=group][aria-disabled='true']");

/** The menu that belongs to this control: aria-controls/aria-owns, else the one listbox that appeared after
 *  opening (portals), else a listbox inside the control's wrapper. Never an unrelated menu already open. */
function findMenu(el: HTMLElement, before: Set<Element>): HTMLElement | "ambiguous" | undefined {
  for (const attr of ["aria-controls", "aria-owns"]) {
    for (const id of (el.getAttribute(attr) ?? "").split(/\s+/).filter(Boolean)) {
      const node = (byIdIn(el, id) ?? el.ownerDocument.getElementById(id)) as HTMLElement | null;
      if (node && isVisible(node) && (node.matches("[role=listbox]") || node.querySelector("[role=option]"))) return node;
    }
  }
  const box = containerOf(el);
  const fresh = visibleListboxes(el).filter((lb) => !before.has(lb));
  if (fresh.length === 1) return fresh[0];
  if (fresh.length > 1) { const near = fresh.filter((lb) => box.contains(lb)); return near.length === 1 ? near[0] : "ambiguous"; }
  const inline = Array.from(box.querySelectorAll<HTMLElement>("[role=listbox]")).filter((lb) => isVisible(lb) && !before.has(lb));
  return inline.length === 1 ? inline[0] : undefined;
}

function menuOpen(el: HTMLElement, before: Set<Element>): boolean {
  if (el.getAttribute("aria-expanded") === "true") return true;
  const menu = findMenu(el, before);
  return menu === "ambiguous" || Boolean(menu && optionsIn(menu).length);
}

function showsChoice(el: FieldEl, chosen: string): boolean {
  const want = normChoice(chosen);
  const shown = normChoice(shownValue(el));
  if (shown && (shown === want || (want.length >= 3 && shown.includes(want)))) return true;
  return Array.from(containerOf(el).querySelectorAll<HTMLInputElement>("input[type=hidden]")).some((h) => h.value && normChoice(h.value) === want);
}

/** The live element for a field: re-found by id when the site re-rendered it. Throws an actionable error when gone. */
function liveElement(fieldId: string, el: HTMLElement, what: string): HTMLElement {
  if (el.isConnected) return el;
  const again = el.id ? el.ownerDocument.getElementById(el.id) : null;
  if (again && again.tagName === el.tagName) {
    state.ids.set(again, fieldId);
    const field = state.fields.get(fieldId);
    if (field) field.element = again;
    return again;
  }
  throw new Error(`The ${what} dropdown was replaced on the page while it was being filled — choose it yourself.`);
}

/** Waits (up to `ms`) for this control's menu to show a stable list of options. */
async function waitForOptions(current: () => HTMLElement, before: Set<Element>, stale: Set<Element>, ms: number, nudge?: () => void) {
  const start = Date.now();
  let signature = "";
  let since = 0;
  let nudged = false;
  let last: HTMLElement[] = [];
  while (Date.now() - start < ms) {
    const el = current();
    const menu = findMenu(el, before);
    if (menu === "ambiguous") return { options: [] as HTMLElement[], ambiguousMenu: true };
    const options = menu ? optionsIn(menu) : [];
    // Right after re-typing, the previous list may still be on screen; give the site time to replace it.
    const outdated = options.length > 0 && options.every((o) => stale.has(o)) && Date.now() - start < 700;
    if (options.length && !outdated) {
      const sig = options.map((o) => o.textContent).join("\u0001");
      if (sig !== signature) { signature = sig; since = Date.now(); last = options; }
      else if (Date.now() - since >= 150) return { options, ambiguousMenu: false };
    } else if (!options.length && nudge && !nudged && Date.now() - start > 450) { nudged = true; nudge(); }
    await pause(50);
  }
  return { options: last.filter((o) => o.isConnected), ambiguousMenu: false };
}

/** Options with one label that are the same choice: each in its own group, or all with one stored value. */
function sameChoice(options: HTMLElement[]): boolean {
  const groups = options.map((o) => o.closest("[role=group], optgroup"));
  if (groups.every(Boolean) && new Set(groups).size === options.length) return true;
  const values = options.map((o) => o.getAttribute("data-value") ?? o.getAttribute("value") ?? o.getAttribute("data-id") ?? "");
  return values.every((v) => v && v === values[0]);
}

type Picked = { index: number; text: string } | { ambiguous: string[] } | undefined;

/** pickOption over full option texts and, when an option has a separate label line, over those labels. Exact wins. */
function pickFromTexts(full: string[], primary: string[], value: string, key?: ChoiceKey): Picked {
  const want = normChoice(value);
  const a = pickOption(full, value, key);
  if (a && "index" in a && normChoice(full[a.index]) === want) return { index: a.index, text: full[a.index] };
  const differs = primary.some((p, i) => p !== full[i]);
  const b = differs ? pickOption(primary, value, key) : undefined;
  if (b && "index" in b && (normChoice(primary[b.index]) === want || !(a && "index" in a))) return { index: b.index, text: primary[b.index] };
  if (a && "index" in a) return { index: a.index, text: full[a.index] };
  return a ?? (b && "ambiguous" in b ? b : undefined);
}
const pickLabeled = (options: HTMLElement[], value: string, key?: ChoiceKey) =>
  pickFromTexts(options.map((o) => squash(o.textContent)), options.map(optionLabel), value, key);

function canScroll(el: Element): boolean {
  if (el.scrollHeight <= el.clientHeight + 4) return false;
  const overflow = viewOf(el).getComputedStyle(el).overflowY;
  return overflow === "auto" || overflow === "scroll" || overflow === "overlay";
}

/** The element that scrolls this menu: the listbox itself, a close ancestor, or a wrapper inside it. */
function scrollerOf(menu: HTMLElement): HTMLElement | undefined {
  if (canScroll(menu)) return menu;
  let node = menu.parentElement;
  for (let depth = 0; node && depth < 3 && !node.matches("body, html, form"); depth += 1, node = node.parentElement) if (canScroll(node)) return node;
  return Array.from(menu.querySelectorAll<HTMLElement>(":scope > *, :scope > * > *")).find(canScroll);
}

/** True when the list holds more rows than are in the DOM (react-window style): it is taller than its options. */
function isVirtualized(scroller: HTMLElement, options: HTMLElement[]): boolean {
  if (options.some((o) => Number(o.getAttribute("aria-setsize")) > options.length)) return true;
  const rendered = options.reduce((h, o) => h + o.getBoundingClientRect().height, 0);
  const row = options.length ? rendered / options.length : 30;
  return scroller.scrollHeight > rendered + row * 2 + 20;
}

function setScroll(el: HTMLElement, top: number) {
  el.scrollTop = top;
  el.dispatchEvent(new (viewOf(el) as Realm).Event("scroll"));
}

type ListEntry = { full: string; primary: string; enabled: boolean; top: number };

/** Scrolls one list from the top (≤ 40 steps), recording every option it renders; stops early on an exact match. */
async function collectVirtual(menu: () => HTMLElement | undefined, scroller: HTMLElement, value: string): Promise<ListEntry[]> {
  const want = normChoice(value);
  const seen = new Map<string, ListEntry>();
  const read = () => {
    const m = menu();
    for (const o of m ? optionsIn(m) : []) {
      const full = squash(o.textContent);
      if (full && !seen.has(full)) seen.set(full, { full, primary: optionLabel(o), enabled: enabledOption(o), top: scroller.scrollTop });
    }
  };
  setScroll(scroller, 0);
  await pause(100);
  read();
  for (let step = 0; step < 40 && scroller.isConnected; step += 1) {
    if ([...seen.values()].some((e) => e.enabled && (normChoice(e.full) === want || normChoice(e.primary) === want))) break;
    const before = scroller.scrollTop;
    setScroll(scroller, before + Math.max(24, scroller.clientHeight * 0.8));
    await pause(100);
    read();
    if (scroller.scrollTop <= before) break; // reached the end
  }
  return [...seen.values()];
}

/** Brings a recorded row back into the DOM and returns its live option element. */
async function scrollToEntry(menu: () => HTMLElement | undefined, scroller: HTMLElement, entry: ListEntry): Promise<HTMLElement | undefined> {
  setScroll(scroller, entry.top);
  for (let i = 0; i < 10; i += 1) {
    await pause(60);
    const m = menu();
    const hit = (m ? optionsIn(m) : []).find((o) => squash(o.textContent) === entry.full && enabledOption(o));
    if (hit) return hit;
  }
  return undefined;
}

/** Waits up to 1.5 s for the control to show `chosen` (ideally with its menu closed). */
async function confirmChoice(current: () => HTMLElement, chosen: string, before: Set<Element>): Promise<boolean> {
  const deadline = Date.now() + 1500;
  while (Date.now() < deadline) {
    await pause(60);
    if (showsChoice(current(), chosen) && !menuOpen(current(), before)) return true;
  }
  return showsChoice(current(), chosen); // shown, though the menu stayed open
}

/**
 * Keyboard fallback for lists that ignore pointer clicks: ArrowDown/ArrowUp following aria-activedescendant
 * until the active option is exactly `chosen`, then Enter. Gives up (false) when the list has no active option.
 */
async function chooseByKeyboard(el: HTMLElement, chosen: string, before: Set<Element>): Promise<boolean> {
  const want = normChoice(chosen);
  const active = () => {
    const id = el.getAttribute("aria-activedescendant");
    const node = id ? (byIdIn(el, id) ?? el.ownerDocument.getElementById(id)) as HTMLElement | null : null;
    return node?.isConnected ? node : undefined;
  };
  const isWanted = (node?: HTMLElement) => Boolean(node && enabledOption(node) && (normChoice(squash(node.textContent)) === want || normChoice(optionLabel(node)) === want));
  el.focus({ preventScroll: true });
  if (!menuOpen(el, before)) { press(el, "ArrowDown"); await pause(150); }
  for (const key of ["ArrowDown", "ArrowUp"] as const) {
    let last: HTMLElement | undefined;
    let still = 0;
    for (let i = 0; i < 400; i += 1) {
      const node = active();
      if (isWanted(node)) { press(el, "Enter"); return confirmChoice(() => el, chosen, before); }
      if (!node && i >= 2) return false; // this list has no keyboard highlight we can follow
      if (node === last) { if (++still >= 2) break; } else { still = 0; last = node; }
      press(el, key);
      await pause(30);
    }
  }
  return false;
}

/**
 * Opens a custom dropdown (only during a fill the user started), finds the option for `value` in this
 * control's own menu and clicks it, then checks the page shows it. Returns the chosen option text.
 */
async function chooseFromMenu(fieldId: string, start: HTMLElement, value: string, key?: ChoiceKey): Promise<string> {
  let el = start;
  const what = fieldName(start);
  const current = () => (el = liveElement(fieldId, el, what));
  const searchable = isInput(start) && !start.readOnly;
  const before = new Set<Element>(visibleListboxes(start));
  const typedBefore = searchable ? (start as HTMLInputElement).value : "";
  let typed = false;
  let sawOptions = false;
  let ambiguous: string[] | undefined;
  let unavailable: string | undefined;
  try {
    let stale = new Set<Element>();
    for (const term of searchable ? searchTerms(value, key) : [value]) {
      if (searchable) { typeInto(current() as HTMLInputElement, term); typed = true; }
      else if (current().getAttribute("aria-expanded") !== "true") { el.scrollIntoView({ block: "center" }); pointerClick(el); }
      const found = await waitForOptions(current, before, stale, 2000, () => { if (current().getAttribute("aria-expanded") !== "true") press(el, "ArrowDown"); });
      if (found.ambiguousMenu) throw new Error(`More than one list opened for ${what} — choose “${value}” yourself.`);
      if (found.options.length) sawOptions = true;
      stale = new Set(found.options);
      const usable = found.options.filter(enabledOption);
      let pick = pickLabeled(usable, value, key);
      let option: HTMLElement | undefined;
      // A virtualised list only renders the rows in view: scroll this list (bounded) to see the rest before
      // settling for anything but an exact match.
      const menu = findMenu(current(), before);
      const scroller = menu && menu !== "ambiguous" ? scrollerOf(menu) : undefined;
      if (scroller && !(pick && "index" in pick && normChoice(pick.text) === normChoice(value)) && isVirtualized(scroller, found.options)) {
        const deep = await collectVirtual(() => { const m = findMenu(current(), before); return m && m !== "ambiguous" ? m : undefined; }, scroller, value);
        const enabled = deep.filter((e) => e.enabled);
        const deepPick = pickFromTexts(enabled.map((e) => e.full), enabled.map((e) => e.primary), value, key);
        if (deepPick && "index" in deepPick) {
          const entry = enabled[deepPick.index];
          option = await scrollToEntry(() => { const m = findMenu(current(), before); return m && m !== "ambiguous" ? m : undefined; }, scroller, entry);
          if (!option) throw new Error(`The ${what} list moved before “${deepPick.text}” could be chosen — choose it yourself.`);
          pick = { index: -1, text: deepPick.text };
        } else {
          pick = deepPick;
          if (!pick) {
            const off = pickFromTexts(deep.map((e) => e.full), deep.map((e) => e.primary), value, key);
            if (off && "index" in off && !deep[off.index].enabled) unavailable = off.text;
          }
        }
      }
      if (pick && "ambiguous" in pick) { ambiguous = pick.ambiguous; break; }
      if (!pick) {
        if (!unavailable) {
          const off = pickLabeled(found.options, value, key);
          if (off && "index" in off && !enabledOption(found.options[off.index])) unavailable = off.text;
        }
        continue;
      }
      const chosen = pick.text;
      option ??= usable[pick.index];
      // The same label on different choices (two "Portland" offices) is a guess: refuse. The same choice listed
      // twice (a "Suggested" group plus the full list, or an identical stored value) is fine.
      const twins = usable.filter((o) => o !== option && squash(o.textContent) === squash(option!.textContent));
      if (twins.length && !sameChoice([option, ...twins])) {
        throw new Error(`“${chosen}” is ambiguous: ${twins.length + 1} ${what} choices have that label — choose the right one yourself.`);
      }
      if (!option.isConnected) { // re-rendered between reading and clicking
        const live = findMenu(current(), before);
        option = (live && live !== "ambiguous" ? optionsIn(live).filter(enabledOption) : []).find((o) => squash(o.textContent) === squash(option!.textContent)) ?? option;
        if (!option.isConnected) throw new Error(`The ${what} list changed before “${chosen}” could be chosen — choose it yourself.`);
      }
      option.scrollIntoView({ block: "nearest" });
      pointerClick(option);
      if (await confirmChoice(current, chosen, before)) { typed = false; return chosen; }
      // Some lists ignore pointer clicks and only answer the keyboard: walk to the exact option and press Enter.
      if (el.isConnected && await chooseByKeyboard(current(), chosen, before)) { typed = false; return chosen; }
      throw new Error(`Couldn't confirm ${what} was set to ${chosen} — choose it yourself.`);
    }
    throw new Error(ambiguous ? `Several ${what} choices match “${value}” (${ambiguous.join(", ")}) — choose the right one yourself.`
      : unavailable ? `“${unavailable}” can't be chosen in ${what} right now (the site disabled it) — choose it yourself.`
      : sawOptions ? `None of the ${what} choices match “${value}” — choose it yourself.`
      : `The ${what} list didn't open — choose “${value}” yourself.`);
  } catch (error) {
    // Leave the control as we found it: restore the search text and close the menu we opened.
    try {
      if (el.isConnected) {
        if (typed) typeInto(el as HTMLInputElement, typedBefore);
        // We typed into a searchable input and are giving up: leave it the way a person would, so a pending
        // search can't reopen the menu after we return.
        // (A page without system focus — background tab, headless — gets no native blur events, so send them too.)
        if (typed && isInput(el)) {
          const view = viewOf(el) as Realm;
          el.blur();
          el.dispatchEvent(new view.FocusEvent("blur"));
          el.dispatchEvent(new view.FocusEvent("focusout", { bubbles: true, composed: true }));
          await pause(80);
        }
        if (menuOpen(el, before)) { press(el, "Escape"); await pause(80); }
        // Not every widget honours Escape: a searchable input closes on blur, a click-toggled control on a second click.
        if (menuOpen(el, before)) {
          if (isInput(el)) el.blur();
          else if (!isSubmitLike(el)) el.click();
          await pause(80);
        }
      }
    } catch { /* best effort */ }
    throw error;
  }
}

function currentValue(field: Field): string {
  if (field.kind === "radio") return radioChecked(field);
  if (field.kind === "checkbox") {
    const boxes = boxesOf(field);
    return boxes.length > 1 ? boxes.filter((g) => g.checked).map(optionText).join("; ") : boxes[0].checked ? "checked" : "";
  }
  if (field.segments) return dateValue(field);
  if (field.prompt) return selectedTexts(field.prompt).join("; ");
  if (field.kind === "combobox" || isSelect(field.element)) return shownValue(field.element);
  if (!isControl(field.element)) return squash(field.element.textContent);
  return field.element.value;
}

type WriteOutcome = { expected: string; check: () => boolean };

async function writeField(fieldId: string, field: Field, value: string, key?: ChoiceKey): Promise<WriteOutcome> {
  if (field.segments) return writeDate(field, value);
  if (field.kind === "checkbox") return writeCheckbox(field, value);
  if (field.prompt) {
    const chosen = await choosePrompt(field, value);
    const box = field.prompt;
    return { expected: chosen, check: () => chosen.split("; ").every((c) => promptShows(box, c)) };
  }
  if (field.kind === "radio" && field.aria) {
    const target = normalize(value);
    const opts = field.aria;
    const choice = opts.find((o) => normalize(ariaOptionText(o)) === target) ?? opts.find((o) => normalize(o.getAttribute("data-value") ?? o.getAttribute("data-v") ?? o.getAttribute("value") ?? "") === target);
    if (!choice) throw new Error("No matching choice was found.");
    if (!ariaChecked(choice)) { if (isSubmitLike(choice)) throw new Error("This choice is a submit button; choose it yourself."); pointerClick(choice); }
    return { expected: ariaOptionText(choice), check: () => ariaChecked(choice) };
  }
  if (field.kind === "radio") {
    const target = normalize(value);
    const radio = field.group!.find((g) => normalize(optionText(g)) === target) ?? field.group!.find((g) => normalize(g.value) === target);
    if (!radio) throw new Error("No matching choice was found.");
    if (!radio.checked) radio.click();
    return { expected: optionText(radio), check: () => radio.checked };
  }
  if (isSelect(field.element)) {
    const select = field.element;
    const { index, text } = selectOption(select, value, key);
    return { expected: text, check: () => select.selectedIndex === index && squash(select.options[index]?.text) === text };
  }
  if (field.kind === "combobox") {
    const chosen = await chooseFromMenu(fieldId, field.element as HTMLElement, value, key);
    return { expected: chosen, check: () => showsChoice(state.fields.get(fieldId)?.element ?? field.element, chosen) };
  }
  const input = field.element as HTMLInputElement | HTMLTextAreaElement;
  setNativeValue(input, value);
  return { expected: value, check: () => normalize(input.value) === normalize(value) };
}

// ----- Autopilot question classes -----

/** Safety class of a question. The old exclusion list still applies: anything it catches is at least "sensitive". */
function verdictFor(signal: string, kind: string, autocomplete = ""): { qclass: QuestionClass; declaration?: DeclarationKind } {
  const ac = autocomplete.toLowerCase();
  const extra = /^cc-|\bcc-/.test(ac) ? " credit card" : /bday/.test(ac) ? " date of birth" : /one-time-code/.test(ac) ? " one-time code" : /password/.test(ac) ? " password" : "";
  const verdict = classifyQuestion(`${signal}${extra}`, kind);
  if (verdict.qclass === "normal" && excluded(`${signal}${extra}`)) return { qclass: "sensitive" };
  return verdict;
}
const verdictProps = (v: { qclass: QuestionClass; declaration?: DeclarationKind }) => ({ qclass: v.qclass, ...(v.declaration ? { declaration: v.declaration } : {}) });

/** A tick box or radio is usable when it, or its label, is visible (custom styles often hide the native box). */
function boxVisible(input: HTMLInputElement): boolean {
  return isVisible(input) || Array.from(input.labels ?? []).some(isVisible);
}

// ----- segmented dates (Workday MM / YYYY boxes and similar) -----

function segmentSignal(input: Element): string {
  return `${input.getAttribute("data-automation-id") ?? ""} ${input.getAttribute("aria-label") ?? ""} ${input.getAttribute("placeholder") ?? ""} ${input.getAttribute("name") ?? ""} ${input.id}`;
}

/** Groups of 2–3 inputs that are the month / day / year boxes of one date, with the wrapper that holds only them. */
function dateGroups(scope: ParentNode): Array<{ wrapper: HTMLElement; segments: Segment[] }> {
  const out: Array<{ wrapper: HTMLElement; segments: Segment[] }> = [];
  const taken = new Set<Element>();
  // Workday: a dateInputWrapper holds one to three dateSection*-input boxes (Education uses a year-only box).
  for (const wrapper of Array.from(scope.querySelectorAll<HTMLElement>("[data-automation-id='dateInputWrapper'], [data-automation-id='dateWidgetInputBox']"))) {
    if (wrapper.parentElement?.closest("[data-automation-id='dateInputWrapper']")) continue;
    const segments = Array.from(wrapper.querySelectorAll<HTMLInputElement>("input[data-automation-id^='dateSection']"))
      .map((el) => ({ part: segmentPart(segmentSignal(el))!, el })).filter((s) => s.part);
    if (!segments.length || new Set(segments.map((s) => s.part)).size !== segments.length) continue;
    segments.forEach((s) => taken.add(s.el));
    out.push({ wrapper, segments });
  }
  for (const input of Array.from(scope.querySelectorAll<HTMLInputElement>("input"))) {
    if (taken.has(input) || !["text", "number", "tel"].includes(input.type.toLowerCase()) || !segmentPart(segmentSignal(input))) continue;
    let node: HTMLElement | null = input.parentElement;
    for (let depth = 0; node && depth < 4 && !node.matches("form, body, html, fieldset"); depth += 1, node = node.parentElement) {
      const all = Array.from(node.querySelectorAll<HTMLElement>("input:not([type=hidden]), select, textarea, button[aria-haspopup], [role=combobox]"));
      if (all.length > 3) break;
      if (all.length < 2) continue;
      const parts = all.map((el) => (isInput(el) ? segmentPart(segmentSignal(el)) : undefined));
      if (parts.some((p) => !p) || new Set(parts).size !== parts.length || !parts.includes("y")) break;
      const segments = all.map((el, i) => ({ part: parts[i]!, el: el as HTMLInputElement }));
      segments.forEach((s) => taken.add(s.el));
      out.push({ wrapper: node, segments });
      break;
    }
  }
  return out;
}

function dateValue(field: Field): string {
  const raw = field.segments!.map((s) => s.el.value.trim());
  return raw.some((v) => /\d/.test(v)) ? raw.join("/") : "";
}

/** Types a segment the way a person would: one key at a time, so masked spin-button boxes accept it. */
function typeSegment(el: HTMLInputElement, text: string) {
  const view = viewOf(el) as Realm;
  const setter = Object.getOwnPropertyDescriptor(view.HTMLInputElement.prototype, "value")?.set;
  const set = (v: string) => { if (setter) setter.call(el, v); else el.value = v; };
  el.focus({ preventScroll: true });
  set("");
  el.dispatchEvent(new view.InputEvent("input", { bubbles: true, composed: true, inputType: "deleteContentBackward" }));
  let typed = "";
  for (const ch of text) {
    const init = { key: ch, code: `Digit${ch}`, keyCode: 48 + Number(ch), which: 48 + Number(ch), bubbles: true, cancelable: true, composed: true };
    const go = el.dispatchEvent(new view.KeyboardEvent("keydown", init));
    el.dispatchEvent(new view.KeyboardEvent("keypress", { ...init, charCode: 48 + Number(ch) }));
    typed += ch;
    // A widget that handled the key itself (preventDefault) keeps its own value; otherwise set it like typing would.
    if (go && el.value !== typed) set(typed);
    el.dispatchEvent(new view.InputEvent("input", { bubbles: true, composed: true, inputType: "insertText", data: ch }));
    el.dispatchEvent(new view.KeyboardEvent("keyup", init));
  }
  el.dispatchEvent(new view.Event("change", { bubbles: true, composed: true }));
  el.dispatchEvent(new view.FocusEvent("blur"));
  el.dispatchEvent(new view.FocusEvent("focusout", { bubbles: true, composed: true }));
}

function writeDate(field: Field, value: string): WriteOutcome {
  const parts = parseDateValue(value);
  if (!parts) throw new Error(`“${value.slice(0, 30)}” isn't a date this field can take — enter it yourself.`);
  const segs = field.segments!;
  if (segs.some((s) => segmentText(s.part, parts) === undefined)) throw new Error("This date needs a month or day that the value doesn't have — enter it yourself.");
  for (const s of segs) typeSegment(s.el, segmentText(s.part, parts)!);
  const order = segs.map((s) => s.part);
  return {
    expected: renderDate(order, parts),
    check: () => segs.every((s) => s.el.isConnected && Number(s.el.value.replace(/\D/g, "")) === Number(segmentText(s.part, parts))),
  };
}

/** Empties a segment with Backspace presses (masked boxes ignore a programmatic empty value). */
function clearSegment(el: HTMLInputElement) {
  const view = viewOf(el) as Realm;
  const setter = Object.getOwnPropertyDescriptor(view.HTMLInputElement.prototype, "value")?.set;
  el.focus({ preventScroll: true });
  for (let i = 0; i < 8 && el.value; i += 1) {
    const init = { key: "Backspace", code: "Backspace", keyCode: 8, which: 8, bubbles: true, cancelable: true, composed: true };
    const go = el.dispatchEvent(new view.KeyboardEvent("keydown", init));
    if (go) { const v = el.value.slice(0, -1); if (setter) setter.call(el, v); else el.value = v; }
    el.dispatchEvent(new view.InputEvent("input", { bubbles: true, composed: true, inputType: "deleteContentBackward" }));
    el.dispatchEvent(new view.KeyboardEvent("keyup", init));
  }
  el.dispatchEvent(new view.Event("change", { bubbles: true, composed: true }));
  el.dispatchEvent(new view.FocusEvent("blur"));
}

function restoreDate(field: Field, original: string) {
  const values = original ? original.split("/") : [];
  field.segments!.forEach((s, i) => {
    const want = values[i] ?? "";
    if (s.el.value.trim() === want) return;
    if (want && /^\d+$/.test(want)) typeSegment(s.el, want); else clearSegment(s.el);
  });
}

// ----- Workday-style multi-select prompts ("How did you hear about us", School, Field of study) -----

const PROMPT_BOX = "[data-automation-id='multiselectInputContainer'], [data-automation-id='multiSelectContainer'], [data-uxi-widget-type='multiselect'], [data-uxi-widget-type='selectinput']";
const PROMPT_OPTION = "[data-automation-id='promptOption'], [data-automation-id='menuItem'], [role=option]";
const SELECTED_ITEM = "[data-automation-id='selectedItem'], [data-automation-id='selectedItemList'] [role=option]";

/** The widget a search input belongs to when it is a prompt (search, then pick from a pop-up list). */
function promptContainer(el: Element): HTMLElement | undefined {
  if (!isInput(el)) return undefined;
  const inBox = el.closest(PROMPT_BOX);
  const search = el.getAttribute("data-automation-id") === "searchBox";
  if (!inBox && !search) return undefined;
  return (el.closest<HTMLElement>("[data-automation-id^='formField']") ?? el.closest<HTMLElement>("[data-automation-id='multiSelectContainer']") ?? (inBox as HTMLElement | null)?.parentElement ?? el.parentElement) ?? undefined;
}

const promptLabelOf = (el: Element) => squash(el.getAttribute("data-automation-label")) || optionLabel(el);

function selectedTexts(box: HTMLElement): string[] {
  return Array.from(box.querySelectorAll<HTMLElement>(SELECTED_ITEM)).filter(isVisible)
    .map((item) => { const opt = item.matches("[data-automation-id='promptOption']") ? item : item.querySelector("[data-automation-id='promptOption']"); return opt ? promptLabelOf(opt) : (squash(item.getAttribute("data-automation-label")) || ownText(item)); })
    .filter(Boolean);
}

function promptShows(box: HTMLElement, text: string): boolean {
  const want = normChoice(text);
  return selectedTexts(box).some((t) => { const n = normChoice(t); return n === want || (want.length >= 3 && n.includes(want)); });
}

/** Visible prompt options outside the widget's own "selected" list (the pop-up is often a portal at the end of <body>). */
function promptOptions(box: HTMLElement): HTMLElement[] {
  return menuRoots(box).flatMap((root) => Array.from(root.querySelectorAll<HTMLElement>(PROMPT_OPTION)))
    .filter((o) => isVisible(o) && !o.closest(SELECTED_ITEM) && !o.closest("[data-automation-id='selectedItemList']") && enabledOption(o))
    // an option row that wraps another option (Workday nests promptOption inside menuItem) counts once
    .filter((o, _, all) => !all.some((p) => p !== o && o.contains(p)));
}

async function waitPromptOptions(box: HTMLElement, stale: Set<Element>, ms: number): Promise<HTMLElement[]> {
  const start = Date.now();
  let sig = ""; let since = 0; let last: HTMLElement[] = [];
  while (Date.now() - start < ms) {
    const opts = promptOptions(box).filter((o) => !stale.has(o));
    if (opts.length) {
      const s = opts.map((o) => o.textContent).join("\u0001");
      if (s !== sig) { sig = s; since = Date.now(); last = opts; } else if (Date.now() - since >= 200) return opts;
    }
    await pause(60);
  }
  return last.filter((o) => o.isConnected);
}

/**
 * Chooses one or more values ("A; B", or a path "Job Board > LinkedIn") in a prompt: search for the value, pick
 * the matching option, and walk into a category when the pick opens a sub-list. Verified by the chosen chip.
 */
async function choosePrompt(field: Field, value: string): Promise<string> {
  const box = field.prompt!;
  const input = field.element as HTMLInputElement;
  const what = fieldName(input);
  const done: string[] = [];
  try {
    for (const want of value.split(/\s*[;\n]\s*/).filter(Boolean)) {
      if (promptShows(box, want)) { done.push(want); continue; }
      const path = want.split(/\s*>\s*/).filter(Boolean);
      const leaf = path[path.length - 1];
      let chosen: string | undefined;
      for (const attempt of [leaf, ""]) {
        // First search for the leaf; if that finds nothing, open the full list and walk the path.
        input.scrollIntoView({ block: "center" });
        input.focus({ preventScroll: true });
        typeInto(input, attempt);
        if (attempt) press(input, "Enter"); else { pointerClick(input); press(input, "ArrowDown"); }
        let stale = new Set<Element>();
        const steps = attempt ? [leaf, leaf, leaf] : [...path, leaf];
        for (let level = 0; level < Math.min(steps.length, 4) && !chosen; level += 1) {
          const options = await waitPromptOptions(box, stale, 2500);
          if (!options.length) break;
          const texts = options.map(promptLabelOf);
          const target = attempt ? leaf : steps[level];
          const pick = pickFromTexts(texts, texts, target);
          if (!pick || "ambiguous" in pick) {
            if (pick && "ambiguous" in pick) throw new Error(`Several ${what} choices match “${target}” (${pick.ambiguous.slice(0, 4).join(", ")}) — choose it yourself.`);
            break;
          }
          const option = options[pick.index];
          const clickable = option.querySelector<HTMLElement>("input[type=radio], input[type=checkbox]") ?? option;
          stale = new Set(options);
          pointerClick(clickable);
          await pause(350);
          if (promptShows(box, pick.text)) chosen = pick.text;
        }
        if (chosen) break;
      }
      if (!chosen) throw new Error(`None of the ${what} choices match “${want}” — choose it yourself.`);
      done.push(chosen);
    }
  } finally {
    try {
      if (input.isConnected && input.value) typeInto(input, "");
      press(input, "Escape");
      input.blur();
      input.dispatchEvent(new (viewOf(input) as Realm).FocusEvent("focusout", { bubbles: true, composed: true }));
    } catch { /* best effort */ }
  }
  return done.join("; ");
}

/** Removes chips the engine chose (undo). Only presses the chip's own remove button. */
async function clearPrompt(field: Field, keep: string): Promise<boolean> {
  const box = field.prompt!;
  const keepSet = new Set(keep.split(/\s*;\s*/).filter(Boolean).map(normChoice));
  for (const item of Array.from(box.querySelectorAll<HTMLElement>(SELECTED_ITEM))) {
    const opt = item.querySelector("[data-automation-id='promptOption']") ?? item;
    if (keepSet.has(normChoice(promptLabelOf(opt)))) continue;
    const remove = item.querySelector<HTMLElement>("[data-automation-id='DELETE_charm'], [aria-label*='remove' i], [aria-label*='delete' i], [data-automation-id*='delete' i]");
    if (!remove || isSubmitLike(remove)) return false;
    pointerClick(remove);
    await pause(200);
  }
  return true;
}

// ----- tick boxes -----

function clickBox(input: HTMLInputElement) {
  if (isVisible(input)) input.click();
  else (Array.from(input.labels ?? []).find(isVisible) ?? input).click();
}

const YES = /^(true|yes|y|checked|check|on|1|agree|tick|ticked|x)$/i;
const NO = /^(false|no|n|unchecked|uncheck|off|0|untick|unticked)$/i;

function writeCheckbox(field: Field, value: string): WriteOutcome {
  const group = field.group && field.group.length > 1 ? field.group : undefined;
  if (group) {
    const wants = value.split(/\s*[;\n]\s*/).map(normalize).filter(Boolean);
    const targets = group.filter((g) => wants.includes(normalize(optionText(g))) || wants.includes(normalize(g.value)));
    if (!wants.length || targets.length < wants.length) throw new Error("No matching choice was found.");
    for (const g of group) if (g.checked !== targets.includes(g)) clickBox(g);
    return { expected: targets.map(optionText).join("; "), check: () => group.every((g) => g.checked === targets.includes(g)) };
  }
  const box = field.element as HTMLInputElement;
  const v = value.trim();
  const want = YES.test(v) ? true : NO.test(v) ? false : undefined;
  if (want === undefined) throw new Error(`“${v.slice(0, 30)}” isn't a yes/no answer for a tick box.`);
  if (box.checked !== want) clickBox(box);
  return { expected: want ? "checked" : "", check: () => box.checked === want };
}

const boxesOf = (field: Field) => (field.group?.length ? field.group : [field.element as HTMLInputElement]);

function restoreBoxes(field: Field, checked: boolean[]) {
  boxesOf(field).forEach((g, i) => { if (checked[i] !== undefined && g.checked !== checked[i]) clickBox(g); });
}

// ----- discovery -----

/** The role=radio options of an ARIA radio group (none when it holds native radios). */
function ariaRadios(holder: HTMLElement): HTMLElement[] {
  if (holder.querySelector("input[type=radio]")) return [];
  return Array.from(holder.querySelectorAll<HTMLElement>("[role=radio]")).filter((o) => isVisible(o) && o.getAttribute("aria-disabled") !== "true" && !(o as HTMLButtonElement).disabled);
}
/** A label element (aria-labelledby) marked required by class (".req", "required"). */
function labelledByRequired(el: Element): boolean {
  return (el.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter(Boolean).some((id) => { const n = byIdIn(el, id); return Boolean(n && (n.matches(".req, [class*='required' i]") || /\*\s*$/.test(n.textContent ?? ""))); });
}

function scan(guarded = true): Descriptor[] {
  clearHighlights();
  state.fields.clear();
  if (scannedByParent()) return [];
  return discover(roots(), guarded);
}

/**
 * Lists the fillable questions in these scopes and registers them in state.fields. Secrets are never listed.
 * Without `guarded`, sensitive / demographic / consent questions and every checkbox are left out (v0.10 behaviour).
 * With `guarded` (Autopilot), they are listed with their `qclass` so the run can decide what it may answer.
 */
function discover(scopes: ParentNode[], guarded: boolean): Descriptor[] {
  const out: Descriptor[] = [];
  const radiosByGroup = new Map<string, HTMLInputElement[]>();
  const boxesByGroup = new Map<string, HTMLInputElement[]>();
  const inDate = new Set<Element>();

  // Segmented dates first, so their boxes are not listed as separate text fields.
  for (const scope of scopes) {
    for (const g of dateGroups(scope)) {
      g.segments.forEach((s) => inDate.add(s.el));
      if (!isVisible(g.wrapper) || g.segments.some((s) => s.el.disabled || !isVisible(s.el))) continue;
      const { label, question } = labelFor(g.wrapper);
      const legend = question || (g.wrapper.closest("fieldset")?.querySelector("legend") ? ownText(g.wrapper.closest("fieldset")!.querySelector("legend")!) : "");
      const verdict = verdictFor(`${legend} ${label}`, "date");
      if (verdict.qclass === "secret" || (!guarded && excluded(`date ${legend} ${label}`))) continue;
      const id = fieldId(g.wrapper);
      const field: Field = { kind: "text", element: g.wrapper, segments: g.segments };
      state.fields.set(id, field);
      out.push({
        id, label: label || legend, question: legend.slice(0, 200), context: contextFor(g.wrapper), inputType: "date", kind: "text",
        required: g.segments.some((s) => s.el.required || s.el.getAttribute("aria-required") === "true") || g.wrapper.getAttribute("aria-required") === "true" || /\*\s*$/.test(legend),
        hasValue: Boolean(dateValue(field)), dateFormat: formatOf(g.segments.map((s) => s.part)), ...verdictProps(verdict),
      });
    }
  }

  for (const scope of scopes) {
    for (const element of Array.from(scope.querySelectorAll<Control>("input, textarea, select"))) {
      const type = isInput(element) ? element.type.toLowerCase() : isSelect(element) ? "select" : "textarea";
      if (inDate.has(element) || BUTTONISH.has(type) || element.disabled) continue;
      if (type === "checkbox") {
        if (!guarded || !boxVisible(element as HTMLInputElement)) continue;
        const name = element.getAttribute("name");
        const key = `${element.form ? fieldId(element.form) : "page"}:${name || fieldId(element)}`;
        boxesByGroup.set(key, [...(boxesByGroup.get(key) ?? []), element as HTMLInputElement]);
        continue;
      }
      if (!isVisible(element)) continue;
      const prompt = promptContainer(element);
      if (!prompt && !(isSelect(element)) && element.readOnly && element.getAttribute("role") !== "combobox") continue;
      if (type === "radio") {
        const key = `${element.form ? fieldId(element.form) : "page"}:${element.name || fieldId(element)}`;
        radiosByGroup.set(key, [...(radiosByGroup.get(key) ?? []), element as HTMLInputElement]);
        continue;
      }
      const { label, question } = labelFor(element);
      const signal = `${type} ${element.getAttribute("name") ?? ""} ${element.id} ${element.getAttribute("autocomplete") ?? ""} ${label}`;
      const kind: FieldKind = prompt ? "combobox" : isSelect(element) ? "select" : isTextarea(element) ? "textarea"
        : element.getAttribute("role") === "combobox" || element.getAttribute("aria-autocomplete") === "list" ? "combobox" : "text";
      const verdict = verdictFor(label, kind, element.getAttribute("autocomplete") ?? "");
      if (verdict.qclass === "secret" || (!guarded && excluded(signal))) continue;
      const id = fieldId(element);
      state.fields.set(id, { kind, element, ...(prompt ? { prompt } : {}) });
      const multi = Boolean(prompt && (prompt.querySelector("[data-automation-id='multiselectInputContainer'], [data-uxi-widget-type='multiselect']") || prompt.matches("[data-uxi-widget-type='multiselect']")));
      out.push({
        id, label, question, context: contextFor(element), inputType: kind === "text" ? type : kind, kind,
        required: element.required || element.getAttribute("aria-required") === "true" || /\*\s*$/.test(question),
        autocomplete: element.getAttribute("autocomplete") ?? undefined,
        name: element.getAttribute("name") || undefined,
        placeholder: element.getAttribute("placeholder") ?? undefined,
        options: isSelect(element)
          ? Array.from(element.options).filter((o) => o.value !== "" && !o.disabled).map((o) => squash(o.text)).filter(Boolean).slice(0, 300)
          : kind === "combobox" && !prompt ? comboboxOptions(element) : undefined,
        ...(!isSelect(element) && !prompt && element.maxLength > 0 ? { maxLength: element.maxLength } : {}),
        hasValue: prompt ? selectedTexts(prompt).length > 0
          : isSelect(element) ? Boolean(element.value) && element.selectedIndex > 0 : kind === "combobox" ? Boolean(shownValue(element).trim()) : Boolean(element.value.trim()),
        ...(multi ? { multi: true } : {}),
        ...verdictProps(verdict),
      });
    }
  }

  // Element-based dropdowns: div role=combobox, and listbox buttons (e.g. Workday) whose menu is a portal.
  for (const scope of scopes) {
    for (const box of Array.from(scope.querySelectorAll<HTMLElement>("[role=combobox], button[aria-haspopup=listbox], [role=button][aria-haspopup=listbox]"))) {
      if (isControl(box) || box.querySelector("input, select, textarea") || !isVisible(box) || box.getAttribute("aria-disabled") === "true") continue;
      if (tag(box) === "BUTTON" && ((box as HTMLButtonElement).disabled || isSubmitLike(box))) continue;
      if (box.parentElement?.closest("[role=combobox]")) continue; // the button inside an already-listed combobox
      const { label, question } = labelFor(box);
      const verdict = verdictFor(label, "combobox");
      if (verdict.qclass === "secret" || (!guarded && excluded(`combobox ${box.id} ${box.getAttribute("name") ?? ""} ${label}`))) continue;
      const id = fieldId(box);
      state.fields.set(id, { kind: "combobox", element: box });
      out.push({ id, label, question, context: contextFor(box), inputType: "combobox", kind: "combobox",
        required: box.getAttribute("aria-required") === "true" || /\*\s*$/.test(question),
        options: comboboxOptions(box), hasValue: Boolean(shownValue(box)), ...verdictProps(verdict) });
    }
  }

  // ARIA radio groups: role=radio buttons (no native radios inside), e.g. yes/no toggles.
  for (const scope of scopes) {
    for (const holder of Array.from(scope.querySelectorAll<HTMLElement>("[role=radiogroup]"))) {
      const options = ariaRadios(holder);
      if (!options.length || !isVisible(holder) || holder.getAttribute("aria-disabled") === "true") continue;
      const { label, question } = labelFor(holder);
      const signal = `radio ${question} ${label} ${options.map(ariaOptionText).join(" ")}`;
      const verdict = verdictFor(`${question} ${label}`, "radio");
      if (verdict.qclass === "secret" || (!guarded && excluded(signal))) continue;
      const v = verdict.qclass === "normal" && excluded(signal) ? { qclass: "sensitive" as QuestionClass } : verdict;
      const id = fieldId(holder);
      state.fields.set(id, { kind: "radio", element: holder, aria: options });
      out.push({
        id, label: label || question, question, context: contextFor(holder), inputType: "radio", kind: "radio",
        required: holder.getAttribute("aria-required") === "true" || /\*\s*$/.test(question) || Boolean(holder.closest(".req, [class*='required' i]")) || Boolean(labelledByRequired(holder)),
        options: options.map(ariaOptionText), hasValue: options.some(ariaChecked), ...verdictProps(v),
      });
    }
  }

  for (const group of radiosByGroup.values()) {
    const question = groupQuestion(group);
    const signal = `radio ${group[0].name} ${question} ${group.map(optionText).join(" ")}`;
    const verdict = verdictFor(`${question} ${group[0].name}`, "radio");
    if (verdict.qclass === "secret" || (!guarded && excluded(signal))) continue;
    // Options that are themselves sensitive ("I am a protected veteran") make the whole question at least sensitive.
    const v = verdict.qclass === "normal" && excluded(signal) ? { qclass: "sensitive" as QuestionClass } : verdict;
    const id = fieldId(group[0]);
    state.fields.set(id, { kind: "radio", element: group[0], group });
    out.push({
      id, label: [question, group[0].name].filter(Boolean).join(" · "), question, context: contextFor(group[0]), inputType: "radio", kind: "radio",
      required: group.some((g) => g.required || g.getAttribute("aria-required") === "true") || group[0].closest("[role=radiogroup]")?.getAttribute("aria-required") === "true" || /\*\s*$/.test(question),
      name: group[0].name || undefined, options: group.map(optionText), hasValue: group.some((g) => g.checked), ...verdictProps(v),
    });
  }

  // Tick boxes (guarded scans only): one box is a statement to tick or not; several with one name are a multi-choice question.
  for (const group of boxesByGroup.values()) {
    const single = group.length === 1;
    const first = group[0];
    const own = single ? labelFor(first) : { label: "", question: "" };
    const question = single ? own.question : groupQuestion(group);
    const legend = single ? (first.closest("fieldset")?.querySelector("legend") ? ownText(first.closest("fieldset")!.querySelector("legend")!) : "") : "";
    const text = [legend, question, single ? own.label : group.map(optionText).join(" ")].filter(Boolean).join(" ");
    const verdict = verdictFor(text, single ? "checkbox" : "checkbox-group");
    if (verdict.qclass === "secret") continue;
    const id = fieldId(first);
    state.fields.set(id, { kind: "checkbox", element: first, group });
    out.push({
      id, label: (single ? own.label : [question, first.name].filter(Boolean).join(" · ")) || question, question: (question || legend).slice(0, 200), context: legend || contextFor(first),
      inputType: "checkbox", kind: "checkbox", name: first.name || undefined,
      required: group.some((g) => g.required || g.getAttribute("aria-required") === "true") || /\*\s*$/.test(question),
      ...(single ? {} : { options: group.map(optionText) }), hasValue: group.some((g) => g.checked), ...verdictProps(verdict),
    });
  }
  return out;
}

// ---------- visual guide ("eye") ----------

const reduceMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
let guide: HTMLDivElement | undefined;

/** Position of an element in the top document's viewport, including same-origin iframe offsets. */
function topRect(el: Element): DOMRect {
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

function ensureGuide(): HTMLDivElement {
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

async function moveGuideTo(el: Element) {
  const g = ensureGuide();
  const r = topRect(el);
  const x = Math.max(4, Math.min(window.innerWidth - 38, r.left - 42));
  const y = Math.max(4, Math.min(window.innerHeight - 38, r.top + r.height / 2 - 17));
  g.style.background = "#176b57";
  g.style.transform = `translate(${x}px, ${y}px)`;
  await pause(reduceMotion() ? 30 : 340);
}

function markGuide(ok: boolean) {
  if (!guide) return;
  guide.style.background = ok ? "#1e8a5a" : "#b4532e";
}

function removeGuide() {
  const g = guide;
  guide = undefined;
  if (g) window.setTimeout(() => g.remove(), reduceMotion() ? 0 : 700);
}

// ---------- page traversal ----------

function scrollAreas(): Array<Element | Window> {
  const inner = Array.from(document.querySelectorAll<HTMLElement>("main, form, section, div"))
    .filter((el) => {
      if (el.scrollHeight <= el.clientHeight + 80 || el.clientHeight < 200) return false;
      const overflow = window.getComputedStyle(el).overflowY;
      return overflow === "auto" || overflow === "scroll";
    })
    .sort((a, b) => b.scrollHeight - a.scrollHeight)
    .slice(0, 2);
  return [window, ...inner];
}

/** Scrolls through the page and large inner scroll areas so lazily rendered questions load, then returns. */
async function revealWholePage() {
  const deadline = Date.now() + 6000;
  for (const area of scrollAreas()) {
    const isWindow = area === window;
    const el = area as HTMLElement;
    const start = isWindow ? window.scrollY : el.scrollTop;
    const viewport = isWindow ? window.innerHeight : el.clientHeight;
    for (let step = 0; step < 40 && Date.now() < deadline; step += 1) {
      const top = isWindow ? window.scrollY : el.scrollTop;
      const max = (isWindow ? document.documentElement.scrollHeight : el.scrollHeight) - viewport;
      if (top >= max - 2) break;
      (isWindow ? window : el).scrollTo({ top: Math.min(max, top + viewport * 0.9), behavior: "auto" });
      await pause(120);
    }
    (isWindow ? window : el).scrollTo({ top: start, behavior: "auto" });
  }
  await pause(80);
}

// ---------- résumé file attachment ----------

type AttachFile = AttachResumeRequest["file"];
type AttachResult = AttachResumeResult;

const UPLOAD_HINT = /upload|attach|browse|drop|drag|choose (a )?file|select (a )?file|resume|résumé|\bcv\b/i;

/** What the user sees for a (often hidden) file input: the input, its label, or an upload area/button around it. */
function fileFront(input: HTMLInputElement): HTMLElement | undefined {
  if (isVisible(input)) return input;
  const label = Array.from(input.labels ?? []).find(isVisible);
  if (label) return label;
  let node: HTMLElement | null = input.parentElement;
  for (let depth = 0; node && depth < 3 && !node.matches("form, body"); depth += 1, node = node.parentElement) {
    if (isVisible(node) && UPLOAD_HINT.test(`${node.getAttribute("aria-label") ?? ""} ${ownText(node)}`.slice(0, 400))) return node;
  }
  return undefined;
}

function fileLabel(input: HTMLInputElement, front: HTMLElement): string {
  const { question } = labelFor(input);
  if (question) return question;
  const text = front === input ? "" : ownText(front);
  return (text || input.getAttribute("name") || input.id || "File upload").slice(0, 120);
}

function scanFiles(): FileFieldDescriptor[] {
  state.fileInputs = new Map();
  if (scannedByParent()) return [];
  const out: FileFieldDescriptor[] = [];
  for (const root of roots()) {
    for (const input of Array.from(root.querySelectorAll<HTMLInputElement>("input[type=file]"))) {
      if (input.disabled) continue;
      const front = fileFront(input);
      if (!front) continue;
      const label = fileLabel(input, front);
      const own = `${label} ${input.getAttribute("name") ?? ""} ${input.id} ${input.getAttribute("aria-label") ?? ""}`;
      if (excluded(own)) continue; // ID documents, passports, etc.
      const id = fieldId(input);
      state.fileInputs.set(id, input);
      const accept = input.getAttribute("accept") || undefined;
      out.push({
        id, label, accept, multiple: input.multiple,
        required: input.required || input.getAttribute("aria-required") === "true" || /\*\s*$/.test(label),
        looksLikeResume: /resume|résumé|\bcv\b|curriculum/i.test(`${own} ${accept ?? ""}`) && !/cover.?letter|transcript|portfolio|writing.?sample|reference/i.test(own),
        currentFiles: Array.from(input.files ?? []).map((f) => f.name.slice(0, 120)),
      });
    }
  }
  return out;
}

/** Whether a file fits an input's accept list (".pdf", "application/pdf", "application/*"). Empty accept takes anything. */
function acceptAllows(accept: string, name: string, mime: string): boolean {
  const tokens = accept.split(",").map((t) => t.trim().toLowerCase()).filter(Boolean);
  if (!tokens.length) return true;
  const lower = name.toLowerCase();
  const type = mime.toLowerCase();
  return tokens.some((t) => (t.startsWith(".") ? lower.endsWith(t) : t.endsWith("/*") ? type.startsWith(t.slice(0, -1)) : t === type));
}

/** Text near the input that shows the attached file's name (upload widgets often render their own preview). */
function previewShows(input: HTMLInputElement, name: string): boolean {
  let node: HTMLElement | null = input.parentElement;
  for (let depth = 0; node && depth < 5 && !node.matches("body"); depth += 1, node = node.parentElement) {
    if (isVisible(node) && (node.innerText ?? "").includes(name)) return true;
    if (node.matches("form")) break;
  }
  return false;
}

const sameFile = (file: File | undefined, mark: AttachedFile) => Boolean(file && file.name === mark.name && file.size === mark.size && file.lastModified === mark.lastModified);

/** Puts the chosen résumé into a file input the way a drop would (never opens the file picker), then checks the page kept it. */
async function attachResume(fieldId: string, file: AttachFile): Promise<AttachResult> {
  const input = state.fileInputs?.get(fieldId);
  const manual = (reason: string): AttachResult => ({ ok: false, manual: true, reason });
  if (!input || !input.isConnected) return manual("The upload field is no longer on the page. Rescan, or attach the file yourself.");
  if (input.disabled) return manual("The upload field is disabled right now. Attach the file yourself when the site allows it.");
  if (!file?.fileName || !file.dataBase64) return manual("No résumé file was provided.");
  const accept = input.getAttribute("accept") ?? "";
  if (!acceptAllows(accept, file.fileName, file.mimeType)) {
    return manual(`This upload only takes ${accept.split(",").map((t) => t.trim()).join(", ")} files, and ${file.fileName} is not one. Attach a matching file yourself.`);
  }
  const view = viewOf(input) as Realm;
  if (typeof view.DataTransfer !== "function") return manual("This browser frame does not allow attaching files automatically. Attach the file yourself.");
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    const binary = atob(file.dataBase64);
    bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  } catch { return manual("The stored résumé file could not be read. Re-upload it in the library, or attach it yourself."); }
  const previous = Array.from(input.files ?? []);
  const blob = new view.File([bytes], file.fileName, { type: file.mimeType, lastModified: Date.now() });
  try {
    const transfer = new view.DataTransfer();
    transfer.items.add(blob);
    input.files = transfer.files;
  } catch { return manual("This site does not accept files set by an extension. Attach the file yourself."); }
  input.dispatchEvent(new view.Event("input", { bubbles: true, composed: true }));
  input.dispatchEvent(new view.Event("change", { bubbles: true, composed: true }));
  await pause(500);
  const mark: AttachedFile = { name: blob.name, size: blob.size, lastModified: blob.lastModified, previous };
  const kept = input.isConnected && sameFile(input.files?.[0], mark);
  const preview = previewShows(input, file.fileName);
  if (!kept && !preview) {
    return manual(input.isConnected
      ? "The site cleared or rejected the file. Attach it yourself using the page's upload button."
      : "The upload field disappeared after the file was set. Check the page; if the file isn't listed, attach it yourself.");
  }
  if (kept) (state.attached ??= new Map()).set(fieldId, mark);
  const note = !kept ? "The site took the file and lists it; to remove it later, use the site's own remove button."
    : preview ? undefined : "The upload field holds the file; the site shows no preview, so check it before submitting.";
  return { ok: true, attachedName: file.fileName, ...(note ? { reason: note } : {}) };
}

/** Undo for attachments: only clears a file input that still holds exactly the file we set. */
function undoAttachments() {
  const results: Array<{ fieldId: string; ok: boolean; reason?: string }> = [];
  for (const [id, mark] of state.attached ?? []) {
    const input = state.fileInputs?.get(id);
    if (!input?.isConnected) { results.push({ fieldId: id, ok: false, reason: "Upload field is no longer available." }); continue; }
    if (!sameFile(input.files?.[0], mark)) { results.push({ fieldId: id, ok: false, reason: "File changed after attaching; left it untouched." }); continue; }
    try {
      const view = viewOf(input) as Realm;
      const transfer = new view.DataTransfer();
      for (const f of mark.previous) transfer.items.add(f);
      input.files = transfer.files;
      input.dispatchEvent(new view.Event("input", { bubbles: true, composed: true }));
      input.dispatchEvent(new view.Event("change", { bubbles: true, composed: true }));
      results.push({ fieldId: id, ok: true });
    } catch { results.push({ fieldId: id, ok: false, reason: "Could not remove the attached file; remove it yourself." }); }
  }
  state.attached?.clear();
  return results;
}

const undoCount = () => state.originals.size + (state.attached?.size ?? 0);

// ---------- fill / undo / capture ----------

type FillItem = { fieldId: string; value: string; key?: string; decline?: boolean; eeoDecline?: boolean };

/** The element that stands for a field on screen (first radio / box of a group, or the control). */
const anchorElement = (field: Field): HTMLElement => (field.kind === "radio" ? radioFirst(field) : field.element) as HTMLElement;
function fieldShown(field: Field): boolean {
  if (field.kind === "radio") return isVisible(radioFirst(field));
  if (field.kind === "checkbox") return boxVisible(field.element as HTMLInputElement);
  return isVisible(field.element);
}

/** Puts a field back to a value read with currentValue() before a write (best effort). */
async function restoreValue(fieldId: string, field: Field, original: OriginalValue) {
  if (field.kind === "radio" && field.aria) {
    const previous = field.aria.find((o) => ariaOptionText(o) === original.value);
    if (previous && !ariaChecked(previous)) pointerClick(previous);
    else if (!previous) throw new Error(`${radioQuestion(field).slice(0, 60) || "This question"} can't be cleared automatically — change it yourself if needed.`);
  } else if (field.kind === "radio") {
    const previous = field.group!.find((g) => g.value === original.checkedId);
    if (previous) previous.click(); else field.group!.forEach((g) => { g.checked = false; g.dispatchEvent(new Event("change", { bubbles: true })); });
  } else if (field.kind === "checkbox") restoreBoxes(field, original.checked ?? []);
  else if (field.segments) restoreDate(field, original.value);
  else if (field.prompt) { if (!(await clearPrompt(field, original.value))) throw new Error(`${fieldName(field.element)} can't be cleared automatically — remove the choice yourself.`); }
  else if (isSelect(field.element)) restoreSelect(field.element, original.value, original.selectIndex);
  else if (field.kind === "combobox") {
    if (!original.value.trim()) throw new Error(`${fieldName(field.element)} can't be emptied automatically — clear it yourself if needed.`);
    await chooseFromMenu(fieldId, field.element as HTMLElement, original.value);
  } else setNativeValue(field.element as HTMLInputElement | HTMLTextAreaElement, original.value);
}

/** The choices a question offers, for picking its "decline to answer" option. Opens a custom dropdown to read them. */
async function choicesOf(fieldId: string, field: Field): Promise<string[]> {
  if (field.kind === "radio") return radioTexts(field);
  if (field.kind === "checkbox") return boxesOf(field).map(optionText);
  if (isSelect(field.element)) return Array.from(field.element.options).filter((o) => o.value !== "" && !o.disabled).map((o) => squash(o.text));
  if (field.prompt) {
    const input = field.element as HTMLInputElement;
    input.focus({ preventScroll: true }); pointerClick(input); press(input, "ArrowDown");
    const texts = (await waitPromptOptions(field.prompt, new Set(), 2000)).map(promptLabelOf);
    press(input, "Escape"); input.blur();
    return texts;
  }
  if (field.kind === "combobox") {
    const listed = comboboxOptions(field.element);
    if (listed.length) return listed;
    let el = field.element as HTMLElement;
    const current = () => (el = liveElement(fieldId, el, fieldName(field.element)));
    const before = new Set<Element>(visibleListboxes(el));
    if (isInput(el)) { el.focus({ preventScroll: true }); press(el, "ArrowDown"); } else pointerClick(el);
    const found = await waitForOptions(current, before, new Set(), 2000, () => press(current(), "ArrowDown"));
    const texts = found.options.filter(enabledOption).map((o) => squash(o.textContent));
    try {
      if (menuOpen(el, before)) { press(el, "Escape"); await pause(80); }
      if (menuOpen(el, before)) { if (isInput(el)) el.blur(); else if (!isSubmitLike(el)) pointerClick(el); await pause(80); }
    } catch { /* best effort */ }
    return texts;
  }
  return [];
}

async function fill(items: FillItem[], final = true) {
  const results: Array<{ fieldId: string; ok: boolean; reason?: string; value?: string }> = [];
  for (const item of items) {
    const field = state.fields.get(item.fieldId);
    if (field && field.kind !== "radio" && !field.element.isConnected) { try { liveElement(item.fieldId, field.element as HTMLElement, ""); } catch { /* reported below */ } }
    if (!field || !anchorElement(field).isConnected || !fieldShown(field)) {
      results.push({ fieldId: item.fieldId, ok: false, reason: "Field is no longer available on the page." });
      continue;
    }
    const decline = item.decline === true || item.eeoDecline === true;
    if (!decline && !String(item.value ?? "").trim()) { results.push({ fieldId: item.fieldId, ok: false, reason: "The reviewed value is empty." }); continue; }
    const anchor = anchorElement(field);
    anchor.scrollIntoView({ block: "center", inline: "nearest", behavior: "auto" });
    await moveGuideTo(anchor);
    const original = currentValue(field);
    const checkedId = field.kind === "radio" && field.group ? field.group.find((g) => g.checked)?.value : undefined;
    const checked = field.kind === "checkbox" ? boxesOf(field).map((g) => g.checked) : undefined;
    const selectIndex = isSelect(field.element) ? field.element.selectedIndex : undefined;
    const before: OriginalValue = { value: original, filledValue: original, checkedId, selectIndex, checked };
    const isChoice = field.kind === "select" || field.kind === "combobox";
    const key = CHOICE_KEYS.find((k) => k === item.key) ?? (isChoice && !field.prompt ? inferChoiceKey(labelFor(field.element).label) : undefined);
    try {
      let value = String(item.value ?? "");
      if (decline) {
        if (field.kind === "text" || field.kind === "textarea" || (field.kind === "checkbox" && !(field.group && field.group.length > 1))) throw new Error("Only a choice question can be declined.");
        const choices = await choicesOf(item.fieldId, field);
        // A value that is exactly one of the choices wins; otherwise the choice that declines to answer.
        const exact = value.trim() ? choices.findIndex((c) => normalize(c) === normalize(value)) : -1;
        const index = exact >= 0 ? exact : pickDeclineOption(choices);
        if (index === undefined) throw new Error("This question offers no “prefer not to answer” choice — answer it yourself.");
        value = choices[index];
      }
      const outcome = await writeField(item.fieldId, field, value, decline ? undefined : key);
      await pause(60);
      if (!outcome.check()) {
        throw new Error(isChoice ? `Couldn't confirm ${fieldName(field.element)} was set to ${outcome.expected} — choose it yourself.` : "The site did not keep the new value.");
      }
      // Filling the same field twice keeps the value from before the first fill, so undo goes all the way back.
      const first = state.originals.get(item.fieldId);
      state.originals.set(item.fieldId, { ...(first ?? before), filledValue: currentValue(field) });
      results.push({ fieldId: item.fieldId, ok: true, ...(decline ? { value } : {}) });
      markGuide(true);
    } catch (error) {
      try {
        if (normalize(original) !== normalize(currentValue(field)) && !(field.kind === "combobox" && !field.prompt && !original)) await restoreValue(item.fieldId, field, before);
      } catch { /* leave as is */ }
      results.push({ fieldId: item.fieldId, ok: false, reason: error instanceof Error ? error.message : "Could not verify the value." });
      markGuide(false);
    }
    await pause(reduceMotion() ? 0 : 120);
  }
  if (!final) return { results, undoAvailable: undoCount() };
  return { results, ...finishFill(results) };
}

/** Ends a fill run: parks the view on the first required field still empty (or the first filled one). */
function finishFill(results: Array<{ fieldId: string; ok: boolean }> = []) {
  removeGuide();
  const scanned = [...state.fields.entries()];
  const next = scanned.find(([, f]) => (f.kind === "radio" ? radioRequired(f) : (isControl(f.element) && f.element.required) || f.element.getAttribute("aria-required") === "true") && !currentValue(f).trim());
  const firstOk = results.find((r) => r.ok);
  const target = next?.[1] ?? (firstOk ? state.fields.get(firstOk.fieldId) : undefined);
  (target?.kind === "radio" ? radioFirst(target) : target?.element)?.scrollIntoView({ block: "center", behavior: reduceMotion() ? "auto" : "smooth" });
  const nextLabel = next ? (next[1].kind === "radio" ? radioQuestion(next[1]) : labelFor(next[1].element).question) : undefined;
  return { undoAvailable: undoCount(), nextRequiredLabel: nextLabel?.slice(0, 80) };
}

/** Scrolls to a field, outlines it briefly and focuses it so the user can answer it. */
function focusField(fieldId: string): boolean {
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

/** Puts a native select back on the option it had (by index when it still shows that text). */
function restoreSelect(select: HTMLSelectElement, text: string, index?: number) {
  const options = Array.from(select.options);
  const target = index !== undefined && index >= 0 && squash(options[index]?.text) === text ? index
    : Math.max(0, options.findIndex((o) => squash(o.text) === text));
  if (select.selectedIndex === target) return;
  select.selectedIndex = target;
  select.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
  select.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
}

async function undo() {
  const results: Array<{ fieldId: string; ok: boolean; reason?: string; kept?: boolean }> = [];
  for (const [id, original] of state.originals) {
    const field = state.fields.get(id);
    if (!field || !anchorElement(field).isConnected) { results.push({ fieldId: id, ok: false, reason: "Field is no longer available." }); continue; }
    // Only what we filled is reverted: a value the user changed (or cleared) afterwards is theirs.
    if (normalize(currentValue(field)) !== normalize(original.filledValue)) {
      results.push({ fieldId: id, ok: false, kept: true, reason: "Kept your change: you edited this field after it was filled." });
      continue;
    }
    try {
      await restoreValue(id, field, original);
      results.push({ fieldId: id, ok: true });
    } catch (error) {
      results.push({ fieldId: id, ok: false, reason: error instanceof Error ? error.message : "Could not restore this field." });
    }
  }
  state.originals.clear();
  return [...results, ...undoAttachments()];
}

/** Question text for a scanned field (radio groups use their group question). */
function questionOf(field: Field): string {
  return (field.kind === "radio" ? radioQuestion(field) : labelFor(field.element).question).replace(/\s*\*\s*$/, "").slice(0, 200);
}

/** Fields we filled whose value the user has since changed or cleared (compared with what we filled). */
function userEdits(): UserEdit[] {
  const edits: UserEdit[] = [];
  for (const [id, original] of state.originals) {
    const field = state.fields.get(id);
    if (!field || !(field.kind === "radio" ? radioFirst(field) : field.element).isConnected) continue;
    const current = currentValue(field);
    if (normalize(current) === normalize(original.filledValue)) continue;
    const question = questionOf(field);
    if (excluded(question)) continue; // never filled in the first place; belt and braces
    edits.push({ fieldId: id, kind: current.trim() ? "changed" : "cleared", question, current: current.slice(0, 2000) });
  }
  return edits;
}

// ---------- multi-page: Next / Continue ----------

/** Visible text / accessible name of a clickable control. */
function controlText(el: HTMLElement): string {
  const value = isInput(el) ? el.value : "";
  return squash(el.innerText || value || el.getAttribute("aria-label") || el.getAttribute("title") || "").slice(0, 80);
}

/**
 * Presses this page's single Next/Continue control, only when every field we filled on this page still holds
 * the value that was filled and checked. Never presses a submit-like control; refuses when unsure.
 */
function continuePage(): ContinueResult {
  // Only fields of the step on screen count: earlier steps' fields are hidden or gone once the wizard moves on.
  const changed = [...state.originals.entries()].filter(([id, original]) => {
    const field = state.fields.get(id);
    if (!field || !anchorElement(field).isConnected || !fieldShown(field)) return false;
    return normalize(currentValue(field)) !== normalize(original.filledValue);
  });
  if (changed.length) {
    return { ok: false, reason: `${changed.length} filled field${changed.length === 1 ? " no longer holds" : "s no longer hold"} the value that was filled and checked. Review the page, then click Next yourself.` };
  }
  const nexts: Array<{ el: HTMLElement; text: string }> = [];
  const submits: string[] = [];
  for (const root of roots()) {
    for (const el of Array.from(root.querySelectorAll<HTMLElement>("button, input[type=submit], input[type=button], [role=button]"))) {
      if (el.closest("[data-rjf-pill], [data-rjf-guide], [data-rjf-badges]") || !isVisible(el)) continue;
      if ((el as HTMLButtonElement).disabled || el.getAttribute("aria-disabled") === "true") continue;
      const text = controlText(el);
      const kind = classifyNavButton(text);
      if (kind === "submit") submits.push(text);
      else if (kind === "next") nexts.push({ el, text });
    }
  }
  if (nexts.length > 1) return { ok: false, reason: `More than one Next-style button is on this page (${[...new Set(nexts.map((n) => `“${n.text}”`))].slice(0, 3).join(", ")}). Click the right one yourself.` };
  if (!nexts.length) {
    return { ok: false, reason: submits.length
      ? `This looks like the last page: the only way on is “${submits[0]}”. Review everything and submit it yourself.`
      : "No Next or Continue button was found on this page. Move on yourself, then scan again." };
  }
  const { el, text } = nexts[0];
  el.scrollIntoView({ block: "center", behavior: "auto" });
  el.click();
  return { ok: true, clicked: text };
}

/** True when the page already shows an application form (3+ visible fields including a contact field). */
function applicationFormVisible(): boolean {
  let count = 0; let contact = false;
  for (const root of roots()) {
    for (const el of Array.from(root.querySelectorAll<HTMLElement>("input, select, textarea"))) {
      const type = (el as HTMLInputElement).type?.toLowerCase();
      if (["hidden", "submit", "button", "reset", "image", "search"].includes(type) || !isVisible(el) || el.closest("[data-rjf-pill], [data-rjf-guide], [data-rjf-badges]")) continue;
      count += 1;
      if (/e-?mail|first.?name|last.?name|full.?name|phone/i.test(`${el.getAttribute("name")} ${el.id} ${el.getAttribute("autocomplete")} ${el.getAttribute("aria-label")} ${el.getAttribute("placeholder")} ${(el as HTMLInputElement).type}`)) contact = true;
    }
  }
  return count >= 3 && contact;
}

/**
 * On a job posting, presses the single Apply control that opens the application form. Never presses a control
 * that would send a form, apply in one click, or share a profile from another site; refuses when unsure.
 * A link to another page is followed in this tab (no pop-ups); in-page buttons are clicked.
 */
function openApplication(): OpenApplicationResult {
  if (applicationFormVisible()) return { ok: false, alreadyOpen: true, reason: "The application form is already open." };
  const found = clickables().filter((c) => !c.el.closest(BANNER_UI));
  const els = found.map((c) => c.el);
  const controls: ApplyControl[] = found.map((c) => ({ text: c.text, href: c.href, submitsForm: c.submitsForm }));
  const pick = pickApplyEntry(controls);
  if (!pick.ok) return { ok: false, reason: pick.reason };
  const el = els[pick.index];
  const text = controls[pick.index].text;
  const href = controls[pick.index].href;
  if (href && href.replace(/#.*$/, "") !== location.href.replace(/#.*$/, "")) {
    // Follow the link in this tab: a new tab would leave the panel on the old page, and pop-ups get blocked.
    location.assign(href);
    return { ok: true, clicked: text, navigating: true };
  }
  el.scrollIntoView({ block: "center", behavior: "auto" });
  el.click();
  return { ok: true, clicked: text, navigating: false };
}

/** Answers the user typed on this page (non-sensitive, scanned fields only), for "Remember answers". */
function capture() {
  return [...state.fields.entries()]
    .map(([id, field]) => {
      const question = field.kind === "radio" ? radioQuestion(field) : labelFor(field.element).question;
      return { fieldId: id, question: question.slice(0, 200), kind: field.kind, value: currentValue(field).slice(0, 2000) };
    })
    .filter((item) => item.question && item.value.trim() && !excluded(item.question));
}

// ---------- highlights ----------

function snapshot(el: HTMLElement): StyleSnapshot { return { outline: el.style.outline, outlineOffset: el.style.outlineOffset, boxShadow: el.style.boxShadow }; }

function clearHighlights() {
  for (const [id, original] of state.highlights) {
    const field = state.fields.get(id);
    const el = (field?.kind === "radio" ? radioFirst(field).closest("fieldset, [role=radiogroup], div") : field?.element) as HTMLElement | null | undefined;
    if (el) { el.style.outline = original.outline; el.style.outlineOffset = original.outlineOffset; el.style.boxShadow = original.boxShadow; }
  }
  state.highlights.clear();
}

function highlight(items: Array<{ fieldId: string; confidence: number; selected: boolean }>) {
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

// ---------- application journey: job details, on-page status, field badges, confirmation ----------

/** Title, company and description of the job on this page. Read only when the panel asks (user action or opt-in detection). */
function jobInfo() {
  const meta = (sel: string) => document.querySelector<HTMLMetaElement>(sel)?.content?.trim() ?? "";
  let posting: Record<string, unknown> | undefined;
  for (const s of Array.from(document.querySelectorAll('script[type="application/ld+json"]'))) {
    try {
      const data = JSON.parse(s.textContent ?? "") as unknown;
      const list = (Array.isArray(data) ? data : [data]) as Array<Record<string, unknown>>;
      posting = list.flatMap((d) => (Array.isArray(d["@graph"]) ? d["@graph"] as Array<Record<string, unknown>> : [d])).find((d) => d["@type"] === "JobPosting");
      if (posting) break;
    } catch { /* not JSON */ }
  }
  const org = posting?.hiringOrganization as Record<string, unknown> | undefined;
  const heading = squash(document.querySelector("h1")?.textContent);
  const title = squash(String(posting?.title ?? "")) || heading || meta('meta[property="og:title"]') || document.title;
  const host = location.hostname.replace(/^(www|careers|jobs|apply|boards)\./, "").split(".")[0] ?? "";
  const company = squash(String(org?.name ?? "")) || meta('meta[property="og:site_name"]') || (host ? host[0].toUpperCase() + host.slice(1) : "");
  // The job text: the block that looks most like a posting, else the page body.
  const JOB_WORDS = /responsibilit|qualification|requirement|what you('|’)ll do|about the role|experience with|nice to have|you will/gi;
  let best: { el: Element; score: number } | undefined;
  for (const el of Array.from(document.querySelectorAll("main, article, section, [class*=description i], [id*=description i], [class*=job i]"))) {
    const text = (el as HTMLElement).innerText ?? "";
    if (text.length < 400) continue;
    const score = (text.match(JOB_WORDS)?.length ?? 0) * 1000 - Math.abs(text.length - 6000) / 10;
    if (!best || score > best.score) best = { el, score };
  }
  const fromLd = posting?.description ? squash(String(posting.description).replace(/<[^>]+>/g, " ")) : "";
  const description = (fromLd || squash((best?.el as HTMLElement | undefined)?.innerText ?? document.body?.innerText ?? "")).slice(0, 8000);
  return { title: title.slice(0, 160), company: company.slice(0, 120), url: location.href.split("#")[0], description };
}

let pill: HTMLDivElement | undefined;
/** A small status pill at the bottom of the page while the extension works. "Stop" asks the panel to stop filling. */
function showStatus(text: string, opts: { done?: number; total?: number; stoppable?: boolean; tone?: "work" | "you" | "ok" }) {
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
function hideStatus() { pill?.remove(); pill = undefined; }

// Badges: small tags beside fields ("Filled for you" / "Needs you"), drawn in an overlay so the site's DOM is untouched.
type Badge = { fieldId: string; kind: "filled" | "needs"; tag: HTMLSpanElement };
let badges: Badge[] = [];
let badgeLayer: HTMLDivElement | undefined;
let badgeFrame = 0;
function anchorOf(fieldId: string): HTMLElement | undefined {
  const field = state.fields.get(fieldId);
  if (!field) return undefined;
  const el = (field.kind === "radio" ? radioFirst(field).closest("fieldset, [role=radiogroup], div") : field.element) as HTMLElement | null;
  return el && el.isConnected ? (isVisible(el) ? el : containerOf(el) as HTMLElement) : undefined;
}
function placeBadges() {
  badgeFrame = 0;
  for (const b of badges) {
    const el = anchorOf(b.fieldId);
    if (!el || el.ownerDocument !== document) { b.tag.style.display = "none"; continue; }
    const r = el.getBoundingClientRect();
    b.tag.style.display = r.width ? "block" : "none";
    b.tag.style.transform = `translate(${Math.max(2, r.right - b.tag.offsetWidth)}px, ${Math.max(2, r.top - 11)}px)`;
  }
}
const schedulePlace = () => { if (!badgeFrame) badgeFrame = window.requestAnimationFrame(placeBadges); };
function markFields(items: Array<{ fieldId: string; kind: "filled" | "needs" }>) {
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
function clearMarks() {
  window.removeEventListener("scroll", schedulePlace, true);
  window.removeEventListener("resize", schedulePlace);
  badgeLayer?.remove(); badgeLayer = undefined; badges = [];
}

// Submission: the user submits; we only notice it. A trusted submit/click on a submit control sets a flag on the
// page, and a confirmation message ("thank you for applying") on this or the next page counts as confirmed.
const CONFIRMED = /thank(s| you) for (applying|your (application|interest|submission)|submitting)|application (has been |was )?(received|submitted|sent|complete)|we('ve| have) received your application|successfully (applied|submitted)|your application is (in|on its way)/i;
let submitSeen = false;
function watchSubmission() {
  if ((window as Window & { __rjfWatching?: boolean }).__rjfWatching) return;
  (window as Window & { __rjfWatching?: boolean }).__rjfWatching = true;
  document.addEventListener("submit", (event) => { if (event.isTrusted) submitSeen = true; }, true);
  document.addEventListener("click", (event) => {
    if (!event.isTrusted) return;
    const target = (event.target as Element | null)?.closest("button, input[type=submit], [role=button]");
    if (target && /submit|apply|send/i.test(`${target.textContent ?? ""} ${(target as HTMLInputElement).value ?? ""} ${target.getAttribute("aria-label") ?? ""}`)) submitSeen = true;
  }, true);
}
function submissionState() {
  const text = squash(document.body?.innerText ?? "").slice(0, 20000);
  const match = text.match(CONFIRMED);
  return { submitSeen, confirmed: Boolean(match), evidence: match ? match[0].slice(0, 80) : "", host: location.hostname };
}

// ---------- Autopilot: page moments, the submit press, repeating sections ----------

const OUR_UI = "[data-rjf-pill], [data-rjf-guide], [data-rjf-badges]";
/** Cookie / consent banners: their "Confirm my choices" buttons are never a page's submit control. */
const BANNER_UI = "#onetrust-consent-sdk, #onetrust-banner-sdk, #CybotCookiebotDialog, .truste_box_overlay, [id*='cookie' i], [class*='cookie' i], [aria-label*='cookie' i], [id*='consent-banner' i], [class*='consent-banner' i]";
/** Labels that classifyNavButton calls "submit" but that do not send this application. */
const NOT_A_SUBMIT = /\b(one|1)[ -]?click\b|\b(quick|instant|express|easy) apply\b|\bapply (with|using|via)\b|\bsign (in|up)\b|\blog ?in\b|\bregister\b|\bcreate (an |your )?account\b|\bsubscribe\b|\bupload\b|\battach\b|\bsearch\b|\bfilters?\b|\bcoupon\b|\bpromo\b/i;

type Clickable = { el: HTMLElement; text: string; href?: string; submitsForm: boolean; isLink: boolean };

/** Visible, enabled clickable controls on the page (links with a real URL, buttons, role=button / role=link). */
function clickables(): Clickable[] {
  const out: Clickable[] = [];
  for (const root of roots()) {
    for (const el of Array.from(root.querySelectorAll<HTMLElement>("a[href], button, input[type=button], input[type=submit], [role=button], [role=link]"))) {
      if (el.closest(OUR_UI) || !isVisible(el)) continue;
      if ((el as HTMLButtonElement).disabled || el.getAttribute("aria-disabled") === "true") continue;
      let href: string | undefined;
      if (tag(el) === "A") {
        const raw = el.getAttribute("href") ?? "";
        if (/^\s*(javascript:|mailto:|tel:)/i.test(raw)) continue;
        if (!/^\s*#/.test(raw)) {
          try { const url = new URL(raw, location.href); if (!/^https?:$/.test(url.protocol)) continue; href = url.href; } catch { continue; }
        }
      }
      const form = (el as HTMLButtonElement).form ?? el.closest("form");
      const submitType = tag(el) === "INPUT" ? (el as HTMLInputElement).type === "submit" : tag(el) === "BUTTON" ? (el as HTMLButtonElement).type === "submit" : false;
      const formHasInputs = Boolean(form && Array.from(form.querySelectorAll<HTMLElement>("input, select, textarea")).some((f) => !["hidden", "submit", "button", "reset", "image"].includes((f as HTMLInputElement).type?.toLowerCase()) && isVisible(f)));
      out.push({ el, text: controlText(el), href, submitsForm: submitType && formHasInputs, isLink: tag(el) === "A" && el.getAttribute("role") !== "button" });
    }
  }
  return out;
}

function isSearchBox(el: Element): boolean {
  return (isInput(el) && el.type.toLowerCase() === "search") || el.getAttribute("role") === "searchbox" || Boolean(el.closest("[role=search]"));
}

function isOtpInput(el: HTMLInputElement, label: string): boolean {
  const ac = (el.getAttribute("autocomplete") ?? "").toLowerCase();
  if (ac.includes("one-time-code")) return true;
  return /\botp\b|one.?time|verification.?code|security.?code|sms.?code|access.?code|passcode|enter (the )?code|\d.?digit code|confirmation.?code/i.test(`${label} ${el.getAttribute("name") ?? ""} ${el.id}`);
}

/** Required by markup or by a trailing "*" on its question. */
function isRequiredControl(el: Element, question: () => string): boolean {
  if ((el as HTMLInputElement).required || el.getAttribute("aria-required") === "true") return true;
  if (el.closest("[role=radiogroup][aria-required='true'], [role=group][aria-required='true']")) return true;
  return /\*\s*$/.test(question());
}

/** Validation errors the page shows now (first few, trimmed). */
function visibleErrors(): string[] {
  const found: string[] = [];
  const add = (text: string) => {
    const t = squash(text).slice(0, 160);
    if (t.length < 3 || /indicates (a )?required|required fields? (are )?marked|^\*$/i.test(t) || found.includes(t)) return;
    found.push(t);
  };
  const SEL = "[role=alert], [aria-live=assertive], [data-automation-id='errorMessage'], [data-automation-id='inputAlert'], [data-automation-id*='errorBanner' i], .error-message, .field-error, .invalid-feedback, .help-block.error, .error-text, [class*='errorMessage'], [class*='error-message' i], [class*='field-error' i], [class*='fieldError'], [class*='validation-error' i], [id*='error' i][aria-live]";
  for (const root of roots()) {
    for (const el of Array.from(root.querySelectorAll<HTMLElement>(SEL))) {
      if (found.length >= 6) break;
      if (el.closest(OUR_UI) || el.closest(BANNER_UI) || !isVisible(el)) continue;
      add(el.innerText ?? el.textContent ?? "");
    }
    // Controls marked invalid: their described-by / error-message text.
    for (const el of Array.from(root.querySelectorAll<HTMLElement>("[aria-invalid=true]"))) {
      if (found.length >= 6 || !isVisible(el)) continue;
      for (const id of `${el.getAttribute("aria-errormessage") ?? ""} ${el.getAttribute("aria-describedby") ?? ""}`.split(/\s+/).filter(Boolean)) {
        const node = byIdIn(el, id) as HTMLElement | null;
        if (node && isVisible(node) && /requir|invalid|enter|must|please|error|valid/i.test(node.textContent ?? "")) add(node.innerText ?? node.textContent ?? "");
      }
    }
  }
  return found.slice(0, 5);
}

const CAPTCHA_FRAME = /recaptcha\/(api2|enterprise)\/(anchor|bframe)|hcaptcha\.com|challenges\.cloudflare\.com|arkoselabs|funcaptcha|captcha-delivery|geo\.captcha|perimeterx|px-captcha/i;

/** A CAPTCHA / bot challenge a person has to solve is on screen. An invisible-CAPTCHA badge alone is not one. */
function captchaVisible(): boolean {
  for (const root of roots()) {
    for (const frame of Array.from(root.querySelectorAll<HTMLIFrameElement>("iframe"))) {
      const src = frame.getAttribute("src") ?? "";
      const title = frame.getAttribute("title") ?? "";
      if (!(CAPTCHA_FRAME.test(src) || /captcha|security challenge|bot check/i.test(title)) || /size=invisible/i.test(src) || frame.closest(".grecaptcha-badge")) continue;
      if (!isVisible(frame)) continue;
      const r = frame.getBoundingClientRect();
      if (r.width >= 60 && r.height >= 50 && r.bottom > 0 && r.right > 0) return true;
    }
    for (const el of Array.from(root.querySelectorAll<HTMLElement>(".g-recaptcha:not([data-size=invisible]), .h-captcha:not([data-size=invisible]), .cf-turnstile, #px-captcha, [id^='captcha' i]:not(input), img[src*='captcha' i], input[name*='captcha' i]:not([type=hidden])"))) {
      if (el.closest(".grecaptcha-badge") || !isVisible(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.width >= 20 && r.height >= 20) return true;
    }
  }
  return false;
}

function visibleText(): string {
  const parts: string[] = [];
  for (const root of roots()) {
    if ((root as Document).body !== undefined) parts.push(((root as Document).body?.innerText ?? ""));
    else for (const child of Array.from(root.children)) parts.push((child as HTMLElement).innerText ?? "");
    if (parts.join(" ").length > 30000) break;
  }
  return squash(parts.join(" ")).slice(0, 20000);
}

function visibleHeadings(): string[] {
  const out: string[] = [];
  for (const root of roots()) {
    for (const h of Array.from(root.querySelectorAll<HTMLElement>("h1, h2, h3, [role=heading], legend, [data-automation-id='pageHeaderText']"))) {
      if (out.length >= 14) break;
      if (h.closest(OUR_UI) || !isVisible(h)) continue;
      const t = squash(h.innerText ?? h.textContent).slice(0, 120);
      if (t && !out.includes(t)) out.push(t);
    }
  }
  return out;
}

type PageRead = {
  features: PageFeatures;
  counts: MomentResult["counts"];
  submits: Clickable[];
  nexts: Clickable[];
  errors: string[];
  fieldKeys: string[];
  emptyRequired: string[];
  headings: string[];
  step?: MomentResult["step"];
  ats: AtsSystem;
  atsVia: string;
};

/** Reads everything the moment classifier and the submit check need, in one pass over the page. */
function readPage(): PageRead {
  let inputs = 0, textInputs = 0, passwordInputs = 0, otpInputs = 0, required = 0, requiredEmpty = 0, fileInputs = 0;
  let confirmPassword = false;
  const fieldKeys: string[] = [];
  const emptyRequired: string[] = [];
  const radios = new Map<string, HTMLInputElement[]>();
  const singleChar: HTMLInputElement[] = [];
  const need = (empty: boolean, label: () => string) => {
    required += 1;
    if (empty) { requiredEmpty += 1; if (emptyRequired.length < 8) emptyRequired.push(label().replace(/\s*\*\s*$/, "").slice(0, 80) || "an unlabeled field"); }
  };
  for (const root of roots()) {
    for (const el of Array.from(root.querySelectorAll<Control>("input, select, textarea"))) {
      if (el.closest(OUR_UI) || el.disabled) continue;
      const type = isInput(el) ? el.type.toLowerCase() : isSelect(el) ? "select" : "textarea";
      if (["hidden", "submit", "button", "reset", "image", "range", "color"].includes(type)) continue;
      if (type === "file") {
        const input = el as HTMLInputElement;
        const front = fileFront(input);
        if (!front) continue;
        fileInputs += 1; inputs += 1; fieldKeys.push(fieldId(input));
        if (isRequiredControl(input, () => fileLabel(input, front))) need(!input.files?.length && !previewShowsAny(input), () => fileLabel(input, front));
        continue;
      }
      const box = type === "checkbox" || type === "radio";
      if (!(box ? boxVisible(el as HTMLInputElement) : isVisible(el))) continue;
      const question = () => labelFor(el).question;
      if (type === "password") {
        passwordInputs += 1;
        if (/confirm|verify|re-?enter|repeat|again|retype/i.test(labelFor(el).label)) confirmPassword = true;
        continue;
      }
      if (isSearchBox(el)) continue;
      if (isInput(el) && !box && isOtpInput(el, labelFor(el).label)) { otpInputs += 1; continue; }
      if (isInput(el) && el.maxLength === 1 && ["text", "tel", "number"].includes(type)) { singleChar.push(el); continue; }
      if (type === "radio") {
        const key = `${el.form ? fieldId(el.form) : "page"}:${(el as HTMLInputElement).name || fieldId(el)}`;
        radios.set(key, [...(radios.get(key) ?? []), el as HTMLInputElement]);
        continue;
      }
      inputs += 1;
      if (!box && !isSelect(el)) textInputs += 1;
      fieldKeys.push(fieldId(el));
      const prompt = promptContainer(el);
      if (isRequiredControl(el, question)) {
        const empty = type === "checkbox" ? !(el as HTMLInputElement).checked
          : prompt ? !selectedTexts(prompt).length
          : isSelect(el) ? !(el.value && !(el.selectedIndex === 0 && isPromptText(el.options[0]?.text ?? "")))
          : el.getAttribute("role") === "combobox" || el.getAttribute("aria-autocomplete") === "list" ? !shownValue(el).trim()
          : !el.value.trim();
        need(empty, question);
      }
    }
    for (const box of Array.from(root.querySelectorAll<HTMLElement>("[role=combobox], button[aria-haspopup=listbox], [role=button][aria-haspopup=listbox]"))) {
      if (isControl(box) || box.querySelector("input, select, textarea") || box.closest(OUR_UI) || !isVisible(box) || box.getAttribute("aria-disabled") === "true") continue;
      if (box.parentElement?.closest("[role=combobox]")) continue;
      inputs += 1; fieldKeys.push(fieldId(box));
      if (isRequiredControl(box, () => labelFor(box).question)) need(!shownValue(box), () => labelFor(box).question);
    }
  }
  for (const root of roots()) {
    for (const holder of Array.from(root.querySelectorAll<HTMLElement>("[role=radiogroup]"))) {
      const options = ariaRadios(holder);
      if (!options.length || holder.closest(OUR_UI) || !isVisible(holder)) continue;
      inputs += 1; fieldKeys.push(fieldId(holder));
      if (holder.getAttribute("aria-required") === "true" || labelledByRequired(holder)) need(!options.some(ariaChecked), () => labelFor(holder).question);
    }
  }
  if (singleChar.length >= 4) otpInputs += singleChar.length;
  else for (const el of singleChar) { inputs += 1; textInputs += 1; fieldKeys.push(fieldId(el)); if (isRequiredControl(el, () => labelFor(el).question)) need(!el.value.trim(), () => labelFor(el).question); }
  for (const group of radios.values()) {
    inputs += 1; fieldKeys.push(fieldId(group[0]));
    if (group.some((g) => isRequiredControl(g, () => groupQuestion(group)))) need(!group.some((g) => g.checked), () => groupQuestion(group));
  }

  const controls = clickables().filter((c) => !c.el.closest(BANNER_UI));
  const applyEntries: string[] = [];
  const riskyApply: string[] = [];
  const submits: Clickable[] = [];
  const nexts: Clickable[] = [];
  const buttons: string[] = [];
  for (const c of controls) {
    if (!c.text) continue;
    if (buttons.length < 60) buttons.push(c.text);
    const entry = classifyApplyEntry(c.text);
    if (entry === "open" && !c.submitsForm) { applyEntries.push(c.text); continue; }
    if (entry === "risky" && !c.submitsForm && /\b(one|1)[ -]?click\b|\b(quick|instant|express) apply\b|\bapply (with|using|via)\b/i.test(c.text)) { riskyApply.push(c.text); continue; }
    if (c.isLink) continue;
    const nav = classifyNavButton(c.text);
    if (nav === "submit" && !NOT_A_SUBMIT.test(c.text)) {
      if (!submits.some((s) => s.el.contains(c.el) || c.el.contains(s.el))) submits.push(c);
    } else if (nav === "next") nexts.push(c);
  }

  const headings = visibleHeadings();
  const text = visibleText();
  let mailto = 0;
  const embedHosts = new Set<string>();
  const markers: AtsSystem[] = [];
  for (const root of roots()) {
    mailto += Array.from(root.querySelectorAll("a[href^='mailto:' i]")).filter(isVisible).length;
    for (const el of Array.from(root.querySelectorAll<HTMLElement>("iframe[src], script[src]"))) {
      try { embedHosts.add(new URL(el.getAttribute("src")!, location.href).hostname); } catch { /* bad URL */ }
    }
    for (const [ats, selector] of ATS_MARKERS) {
      if (markers.includes(ats)) continue;
      try { if (root.querySelector(selector)) markers.push(ats); } catch { /* selector unsupported */ }
    }
  }
  const { ats, via } = detectAts({ host: location.hostname, path: `${location.pathname}${location.search}`, embedHosts: [...embedHosts].filter((h) => h !== location.hostname), markers });
  const features: PageFeatures = {
    url: location.href, title: document.title, headings, text, inputs, textInputs, passwordInputs, confirmPassword, otpInputs,
    captcha: captchaVisible(), buttons, applyEntries, riskyApplyEntries: riskyApply, submitLabels: submits.map((s) => s.text), nextLabels: nexts.map((n) => n.text),
    mailtoLinks: mailto, fileInputs,
  };
  return {
    features, counts: { inputs, required, requiredEmpty, buttons: controls.filter((c) => !c.isLink).length },
    submits, nexts, errors: visibleErrors(), fieldKeys, emptyRequired, headings,
    step: parseStep(`${headings.join(" · ")} ${text.slice(0, 4000)}`, headings), ats, atsVia: via,
  };
}

/** Whether an upload widget lists a file next to this input (the site keeps the file itself). */
function previewShowsAny(input: HTMLInputElement): boolean {
  let node: HTMLElement | null = input.parentElement;
  for (let depth = 0; node && depth < 4 && !node.matches("body, form"); depth += 1, node = node.parentElement) {
    if (isVisible(node) && /\.(pdf|docx?|rtf|txt|odt)\b/i.test(node.innerText ?? "")) return true;
  }
  return false;
}

/** Submit permission armed by RJF_PAGE_MOMENT {gateToken}: one press, same URL, within 60 s. */
let armed: { token: string; url: string; at: number } | undefined;
const ARM_MS = 60_000;

type MomentResponse = { ok: true; moment: MomentResult; frame: "top" | "child"; url: string; scannedByParent?: boolean };

function pageMoment(): MomentResponse {
  const m = readMoment();
  return { ok: true, moment: m.result, frame: m.frame, url: location.href, ...(m.scannedByParent ? { scannedByParent: true } : {}) };
}

function readMoment(): { result: MomentResult; frame: "top" | "child"; scannedByParent?: boolean } {
  const frame = window === window.top ? "top" : "child";
  if (scannedByParent()) {
    return { frame, scannedByParent: true, result: { moment: "unknown", ats: "generic", confidence: "low", signals: ["same-origin frame: read by the parent page"], counts: { inputs: 0, required: 0, requiredEmpty: 0, buttons: 0 }, errors: [] } };
  }
  const read = readPage();
  const verdict = classifyMoment(read.features);
  const submitLabel = read.submits.length === 1 ? read.submits[0].text : undefined;
  const signals = [...verdict.signals, `ats ${read.ats} (${read.atsVia})`];
  if (read.submits.length > 1) signals.push(`${read.submits.length} submit-like controls`);
  return { frame, result: {
    moment: verdict.moment, ats: read.ats, confidence: verdict.confidence, signals: signals.slice(0, 14),
    ...(read.step ? { step: read.step } : {}),
    counts: read.counts,
    ...(submitLabel ? { submitLabel } : {}),
    errors: read.errors,
  } };
}

// ----- the submit press (RJF_SUBMIT_PAGE only) -----

function snapshotPage(read?: PageRead): PageSnapshot {
  const r = read ?? readPage();
  return {
    url: location.href, text: r.features.text, headings: r.headings, errors: r.errors, captcha: r.features.captcha, fieldKeys: r.fieldKeys,
    ...(r.submits.length === 1 ? { submitLabel: r.submits[0].text } : {}), ...(r.step ? { step: r.step } : {}),
  };
}

const normLabel = (s: string) => s.normalize("NFKC").toLocaleLowerCase().replace(/[’']/g, "").replace(/[^\p{L}\p{N} ]/gu, " ").replace(/\s+/g, " ").trim();

/**
 * Presses this page's single Submit control after re-checking everything on its own, then watches the page for
 * up to ~15 s and reports what happened. The only code path that presses a submit control.
 */
async function submitPage(request: { gateToken?: unknown; expectLabel?: unknown }): Promise<SubmitResult & { gateToken?: string; checks?: string[] }> {
  const refuse = (reason: string, errors?: string[]): SubmitResult => ({ ok: false, outcome: "refused", reason, ...(errors?.length ? { errors } : {}) });
  const token = typeof request.gateToken === "string" ? request.gateToken.trim() : "";
  if (!token) return refuse("No submit permission token was given.");
  const arm = armed;
  if (!arm || arm.token !== token) return refuse("The submit permission token doesn't match the one armed for this page. Read the page moment again.");
  if (Date.now() - arm.at > ARM_MS) { armed = undefined; return refuse("The submit permission expired (older than 60 s). Read the page moment again."); }
  if (arm.url !== location.href) { armed = undefined; return refuse("The page address changed since the submit permission was armed."); }
  armed = undefined; // one press per arm
  if (scannedByParent()) return refuse("This frame is part of its parent page; send the request to the page that shows the form.");
  const read = readPage();
  const checks: string[] = [];
  const verdict = classifyMoment(read.features);
  if (verdict.moment !== "form" && verdict.moment !== "review") {
    if (!read.submits.length && read.features.inputs === 0 && Array.from(document.querySelectorAll("iframe")).some((f) => isVisible(f) && f.getBoundingClientRect().height > 200)) {
      return refuse("The form is inside an embedded frame. Send the submit request to that frame.");
    }
    return refuse(`This page isn't an application step (it looks like: ${verdict.moment}).`);
  }
  checks.push(`moment ${verdict.moment}`);
  if (read.features.captcha) return { ok: false, outcome: "refused", reason: "A robot check is showing. Complete it on the page; it is never solved automatically." };
  checks.push("no visible challenge");
  if (read.submits.length === 0) return refuse("No submit button was found on this page.");
  if (read.submits.length > 1) return refuse(`More than one submit-like button is on this page (${read.submits.slice(0, 3).map((s) => `“${s.text}”`).join(", ")}). Press the right one yourself.`);
  const target = read.submits[0];
  checks.push(`single submit “${target.text}”`);
  const expect = typeof request.expectLabel === "string" ? request.expectLabel : "";
  if (expect && normLabel(expect) !== normLabel(target.text)) return refuse(`The submit button now reads “${target.text}”, not “${expect}”. Check the page.`);
  if (!isVisible(target.el) || (target.el as HTMLButtonElement).disabled || target.el.getAttribute("aria-disabled") === "true") return refuse("The submit button is hidden or switched off.");
  if (read.counts.requiredEmpty > 0) return refuse(`${read.counts.requiredEmpty} required field(s) are still empty: ${read.emptyRequired.slice(0, 5).join(", ")}.`);
  checks.push("required fields filled");
  if (read.errors.length) return refuse("The page shows validation errors.", read.errors);
  checks.push("no validation errors");

  const before = snapshotPage(read);
  let unloading = false;
  const onUnload = () => { unloading = true; };
  window.addEventListener("pagehide", onUnload);
  window.addEventListener("beforeunload", onUnload);
  submitSeen = true;
  target.el.scrollIntoView({ block: "center", behavior: "auto" });
  target.el.click();
  const pressed = target.text;
  const start = Date.now();
  try {
    for (;;) {
      await pause(300);
      const elapsed = Date.now() - start;
      if (unloading) return { ok: true, outcome: "navigated_unconfirmed", pressed, reason: "The page is loading a new document; read its moment to confirm.", gateToken: token, checks };
      // Answer well within the caller's own timeout (the background waits ~12 s).
      const final = elapsed >= 9500;
      const judged = judgeSubmit(before, snapshotPage(), elapsed, final);
      if (judged) {
        const ok = judged.outcome === "confirmed" || judged.outcome === "step_advanced" || judged.outcome === "navigated_unconfirmed";
        const errors = judged.outcome === "validation_error" ? visibleErrors() : undefined;
        return { ok, outcome: judged.outcome, pressed, reason: judged.detail, ...(errors?.length ? { errors } : {}), gateToken: token, checks };
      }
    }
  } finally {
    window.removeEventListener("pagehide", onUnload);
    window.removeEventListener("beforeunload", onUnload);
  }
}

// ----- repeating sections: Work Experience / Education / Websites -----

const WORKDAY_SECTION: Record<RepeaterSection, string> = {
  experience: "[data-automation-id='workExperienceSection']",
  education: "[data-automation-id='educationSection']",
  websites: "[data-automation-id='websiteSection'], [data-automation-id='websitesSection']",
};
const SECTION_NAME: Record<RepeaterSection, string> = { experience: "Work Experience", education: "Education", websites: "Websites" };
const HEADING_SEL = "h1, h2, h3, h4, h5, legend, [role=heading]";

function entryControls(scope: ParentNode): HTMLElement[] {
  return Array.from(scope.querySelectorAll<HTMLElement>("input:not([type=hidden]):not([type=button]):not([type=submit]):not([type=file]), select, textarea, button[aria-haspopup=listbox], [role=combobox]"))
    .filter((el) => (isInput(el) && ["checkbox", "radio"].includes(el.type) ? boxVisible(el) : isVisible(el)) && !(el as HTMLInputElement).disabled);
}

function addControls(scope: ParentNode): HTMLElement[] {
  return Array.from(scope.querySelectorAll<HTMLElement>("button, [role=button], input[type=button]"))
    .filter((el) => isVisible(el) && !(el as HTMLButtonElement).disabled && el.getAttribute("aria-disabled") !== "true" && isAddControl(controlText(el)) && !el.closest(OUR_UI));
}

function findSection(section: RepeaterSection): HTMLElement | undefined {
  for (const root of roots()) {
    const wd = Array.from(root.querySelectorAll<HTMLElement>(WORKDAY_SECTION[section])).find(isVisible);
    if (wd) return wd;
  }
  for (const root of roots()) {
    for (const h of Array.from(root.querySelectorAll<HTMLElement>(HEADING_SEL))) {
      if (!isVisible(h) || sectionOfHeading(ownText(h)) !== section || entryIndexOfHeading(ownText(h)) !== undefined) continue;
      let node: HTMLElement | null = h.parentElement;
      for (let depth = 0; node && depth < 6 && !node.matches("body, html, main, form"); depth += 1, node = node.parentElement) {
        const other = Array.from(node.querySelectorAll<HTMLElement>(HEADING_SEL)).some((x) => { const kind = sectionOfHeading(ownText(x)); return x !== h && isVisible(x) && kind !== undefined && kind !== section; });
        const footer = Array.from(node.querySelectorAll<HTMLElement>("button, input[type=submit]")).some((b) => isVisible(b) && classifyNavButton(controlText(b)) !== "other");
        if (other || footer) break;
        if (addControls(node).length || entryControls(node).length) return node;
      }
    }
  }
  return undefined;
}

/** The entries already in a section: blocks headed "Work Experience 1/2…", else fieldsets / groups, else the section itself. */
function entryGroups(section: HTMLElement): HTMLElement[] {
  const numbered = Array.from(section.querySelectorAll<HTMLElement>(`${HEADING_SEL}, [data-automation-id*='panelHeader' i]`)).filter((h) => isVisible(h) && entryIndexOfHeading(ownText(h)) !== undefined);
  if (numbered.length) {
    return numbered.map((h) => {
      let node = h.parentElement!;
      while (node.parentElement && node.parentElement !== section && section.contains(node.parentElement)
        && numbered.filter((x) => node.parentElement!.contains(x)).length === 1) node = node.parentElement;
      return node;
    }).filter((g, i, all) => all.indexOf(g) === i);
  }
  const groups = Array.from(section.querySelectorAll<HTMLElement>("fieldset, [role=group]")).filter((g) => isVisible(g) && entryControls(g).length >= 2);
  if (groups.length) return groups.filter((g) => !groups.some((o) => o !== g && o.contains(g)));
  return entryControls(section).length ? [section] : [];
}

function groupHasValues(group: HTMLElement): boolean {
  return entryControls(group).some((el) => {
    if (isInput(el) && ["checkbox", "radio"].includes(el.type)) return false;
    if (isSelect(el)) return el.selectedIndex > 0 && Boolean(el.value);
    if (isInput(el) || isTextarea(el)) return Boolean(el.value.trim());
    return Boolean(shownValue(el));
  });
}

type EntryResult = { index: number; ok: boolean; action: "filled" | "kept" | "added" | "skipped"; filled: string[]; failed: Array<{ question: string; reason: string }>; reason?: string };

const ENTRY_CHOICE_KEY: Partial<Record<string, ChoiceKey>> = { degree: "degree" };

async function fillEntryGroup(group: HTMLElement, section: RepeaterSection, values: EntryValues): Promise<Omit<EntryResult, "index" | "action">> {
  const descriptors = discover([group], true);
  const items: Array<FillItem & { entryKey: string }> = [];
  const names = new Map<string, string>();
  const current = /^(true|yes|1)$/i.test(values.current ?? "");
  for (const d of descriptors) {
    if (d.qclass === "secret" || d.hasValue) continue;
    const key = entryFieldKey(d.question || d.label.split(" · ")[0], section);
    if (!key) continue;
    let value = values[key] ?? "";
    if (key === "current") value = current ? "checked" : "";
    if (key === "endDate" && current) continue;
    if (!value.trim()) continue;
    if (d.kind === "checkbox" && key !== "current") continue;
    items.push({ fieldId: d.id, value, key: ENTRY_CHOICE_KEY[key], entryKey: key });
    names.set(d.id, d.question || key);
  }
  // "I currently work here" first: it often hides the "To" date.
  items.sort((a, b) => Number(b.entryKey === "current") - Number(a.entryKey === "current"));
  const { results } = await fill(items.map(({ entryKey: _k, ...item }) => item), false);
  const filled = results.filter((r) => r.ok).map((r) => names.get(r.fieldId) ?? r.fieldId);
  const failed = results.filter((r) => !r.ok).map((r) => ({ question: names.get(r.fieldId) ?? r.fieldId, reason: r.reason ?? "" }));
  // An inline editor's own Save (never one that would send the whole form).
  const saves = Array.from(group.querySelectorAll<HTMLElement>("button, [role=button]")).filter((b) => isVisible(b) && isEntrySave(controlText(b)) && !(b as HTMLButtonElement).disabled);
  let reason: string | undefined;
  if (saves.length === 1 && filled.length) {
    const save = saves[0];
    if (isSubmitLike(save) || classifyNavButton(controlText(save)) === "submit") reason = "Its Save could send the whole form, so press it yourself.";
    else { save.click(); await pause(400); }
  } else if (saves.length > 1) reason = "It has more than one Save button, so press the right one yourself.";
  return { ok: failed.length === 0 && items.length > 0, filled, failed, ...(reason ? { reason } : {}) };
}

/**
 * Fills a repeating section from the given entries: fills empty entries already shown, presses the section's
 * Add / Add Another for the rest (only a control that cannot submit the form), and leaves entries that already
 * hold values alone. Added entries are not removed by undo; their values are.
 */
async function fillEntries(section: RepeaterSection, entries: EntryValues[]): Promise<{ ok: boolean; added: number; results: EntryResult[]; reason?: string }> {
  if (scannedByParent()) return { ok: false, added: 0, results: [], reason: "This frame is part of its parent page." };
  if (!SECTION_NAME[section]) return { ok: false, added: 0, results: [], reason: "Unknown section." };
  let sec = findSection(section);
  if (!sec) return { ok: false, added: 0, results: [], reason: `No ${SECTION_NAME[section]} section was found on this page.` };
  const results: EntryResult[] = [];
  let added = 0;
  for (let i = 0; i < entries.length && i < 12; i += 1) {
    let groups = entryGroups(sec);
    let action: EntryResult["action"] = "filled";
    if (!groups[i]) {
      const adds = addControls(sec).filter((b) => !groups.some((g) => g.contains(b) && g !== sec));
      const add = adds.length ? adds[adds.length - 1] : undefined;
      if (!add) { results.push({ index: i, ok: false, action: "skipped", filled: [], failed: [], reason: "The section shows no Add button." }); break; }
      if (isSubmitLike(add)) { results.push({ index: i, ok: false, action: "skipped", filled: [], failed: [], reason: "Its Add button could send the whole form, so press it yourself." }); break; }
      if (new Set(adds.map((a) => normLabel(controlText(a)))).size > 1 && adds.length > 1) { results.push({ index: i, ok: false, action: "skipped", filled: [], failed: [], reason: "It has more than one Add button, so press the right one yourself." }); break; }
      const count = groups.length;
      add.scrollIntoView({ block: "center" });
      add.click();
      for (let t = 0; t < 30; t += 1) {
        await pause(100);
        sec = findSection(section) ?? sec;
        groups = entryGroups(sec);
        if (groups.length > count && entryControls(groups[groups.length - 1]).length) break;
      }
      if (groups.length <= count) { results.push({ index: i, ok: false, action: "skipped", filled: [], failed: [], reason: "The page opened no new entry." }); break; }
      added += 1;
      action = "added";
    } else if (groupHasValues(groups[i])) {
      results.push({ index: i, ok: true, action: "kept", filled: [], failed: [], reason: "This entry already has values; left as it is." });
      continue;
    }
    const group = groups[i] ?? groups[groups.length - 1];
    const r = await fillEntryGroup(group, section, entries[i]);
    results.push({ index: i, action, ...r });
  }
  finishFill();
  return { ok: results.length > 0 && results.every((r) => r.ok), added, results };
}

// ---------- messaging ----------

if (!state.installed && chromeApi?.runtime?.onMessage) {
  state.installed = true;
  chromeApi.runtime.onMessage.addListener((message, _sender, respond) => {
    const type = String(message.type);
    if (type === "RJF_PING") { respond({ ok: true, build: BUILD }); return false; }
    if (type === "RJF_SCAN_PAGE") {
      if (scannedByParent()) { respond({ ok: true, fields: [], fileFields: [], pageTitle: document.title.slice(0, 120) }); return false; }
      void (window === window.top && message.reveal !== false ? revealWholePage() : Promise.resolve())
        .catch(() => undefined)
        .then(() => { const fields = scan(); respond({ ok: true, fields, fileFields: scanFiles(), pageTitle: document.title.slice(0, 120) }); });
      return true;
    }
    if (type === "RJF_HIGHLIGHT_FIELDS") {
      highlight(Array.isArray(message.fields) ? message.fields as Array<{ fieldId: string; confidence: number; selected: boolean }> : []);
      respond({ ok: true });
      return false;
    }
    if (type === "RJF_CLEAR_HIGHLIGHTS") { clearHighlights(); clearMarks(); respond({ ok: true }); return false; }
    if (type === "RJF_FILL_FIELDS") {
      const fields = Array.isArray(message.fields) ? message.fields as FillItem[] : [];
      void fill(fields, message.final !== false).then((response) => respond({ ok: true, ...response }), () => respond({ ok: false, error: "Filling stopped unexpectedly." }));
      return true;
    }
    if (type === "RJF_FINISH_FILL") { respond({ ok: true, ...finishFill() }); return false; }
    if (type === "RJF_FOCUS_FIELD") { respond({ ok: focusField(String(message.fieldId ?? "")) }); return false; }
    if (type === "RJF_ATTACH_RESUME") {
      // Only after the user clicks "Attach" in the panel. The file content is never logged or sent elsewhere.
      void attachResume(String(message.fieldId ?? ""), message.file as AttachFile)
        .then(respond, () => respond({ ok: false, manual: true, reason: "Attaching stopped unexpectedly. Attach the file yourself." }));
      return true;
    }
    if (type === "RJF_UNDO_FIELDS") { clearMarks(); void undo().then((results) => respond({ ok: true, results })); return true; }
    if (type === "RJF_USER_EDITS") { respond({ ok: true, edits: userEdits() }); return false; }
    if (type === "RJF_CONTINUE_PAGE") {
      let result: ContinueResult;
      try { result = !scannedByParent() ? continuePage() : { ok: false, reason: "This frame is part of its parent page; the parent moves to the next step." }; }
      catch { result = { ok: false, reason: "Could not move to the next page. Click Next yourself." }; }
      respond(result);
      return false;
    }
    if (type === "RJF_OPEN_APPLICATION") {
      let result: OpenApplicationResult;
      try { result = !scannedByParent() ? openApplication() : { ok: false, reason: "This frame is part of its parent page; the parent opens the application." }; }
      catch { result = { ok: false, reason: "Could not open the application. Press Apply yourself." }; }
      respond(result);
      return false;
    }
    if (type === "RJF_PAGE_MOMENT") {
      try {
        const response = pageMoment();
        const token = typeof message.gateToken === "string" ? message.gateToken.trim() : "";
        if (token && !response.scannedByParent) armed = { token, url: location.href, at: Date.now() };
        respond(response);
      } catch { respond({ ok: false, moment: { moment: "unknown", ats: "generic", confidence: "low", signals: ["could not read the page"], counts: { inputs: 0, required: 0, requiredEmpty: 0, buttons: 0 }, errors: [] } }); }
      return false;
    }
    if (type === "RJF_SUBMIT_PAGE") {
      // The only message that presses a submit control, and only after its own checks (see submitPage).
      void submitPage(message).then(respond, () => respond({ ok: false, outcome: "refused", reason: "Submitting stopped unexpectedly. Check the page." } satisfies SubmitResult));
      return true;
    }
    if (type === "RJF_FILL_ENTRIES") {
      const section = String(message.section ?? "") as RepeaterSection;
      const entries = Array.isArray(message.entries) ? (message.entries as unknown[]).filter((e): e is EntryValues => Boolean(e) && typeof e === "object") : [];
      void fillEntries(section, entries).then(respond, () => respond({ ok: false, added: 0, results: [], reason: "Filling the section stopped unexpectedly." }));
      return true;
    }
    if (type === "RJF_CAPTURE_ANSWERS") { respond({ ok: true, answers: capture() }); return false; }
    if (type === "RJF_JOB_INFO") { respond(window === window.top ? { ok: true, job: jobInfo() } : { ok: true }); return false; }
    if (type === "RJF_PAGE_STATUS") {
      if (message.hide) hideStatus();
      else showStatus(String(message.text ?? "").slice(0, 120), { done: Number(message.done) || 0, total: Number(message.total) || 0, stoppable: message.stoppable === true, tone: message.tone as "work" | "you" | "ok" | undefined });
      respond({ ok: true });
      return false;
    }
    if (type === "RJF_MARK_FIELDS") {
      markFields((Array.isArray(message.fields) ? message.fields as Array<{ fieldId: string; kind: "filled" | "needs" }> : []).filter((f) => f.kind === "filled" || f.kind === "needs"));
      respond({ ok: true });
      return false;
    }
    if (type === "RJF_CHECK_SUBMISSION") { watchSubmission(); respond({ ok: true, ...submissionState() }); return false; }
    if (type === "RJF_PAGE_TEXT") {
      // Only requested after the user clicks "Draft with AI": visible page text as job context.
      const text = window === window.top ? squash(document.body?.innerText ?? "").slice(0, 4000) : "";
      respond({ ok: true, text });
      return false;
    }
    return false;
  });
}
})();
