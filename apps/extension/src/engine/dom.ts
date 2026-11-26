// Page engine — Reading the page: roots (shadow DOM, same-origin frames), visibility, labels and questions, field ids, shown values.
import type { DeclarationKind, QuestionClass } from "../features/bot/contracts";
import { classifyQuestion } from "./questions";
import { withRules } from "./rules/apply";
import { state, tag, isSelect, isTextarea, isInput, isControl, squash, excluded, type FieldEl, type Field } from "./core";

// ---------- discovery ----------

/** Document, open shadow roots and same-origin iframes, recursively. Cross-origin frames run their own copy. */
export function roots(): Array<Document | ShadowRoot> {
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
export function scannedByParent(): boolean {
  try { return window !== window.top && window.frameElement !== null; } catch { return false; }
}

export function viewOf(el: Element): Window { return el.ownerDocument.defaultView ?? window; }

export function isVisible(element: Element): boolean {
  if (!element.isConnected || (element as HTMLElement).hidden) return false;
  const style = viewOf(element).getComputedStyle(element);
  if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") return false;
  if (element.closest("[hidden],[aria-hidden='true'],[inert]")) return false;
  return element.getClientRects().length > 0;
}

/** Text of a label/element without the text of controls nested inside it (e.g. a wrapped <select>'s options). */
export function ownText(node: Element): string {
  const clone = node.cloneNode(true) as Element;
  clone.querySelectorAll("select, option, input, textarea, button, script, style, [role=listbox]").forEach((n) => n.remove());
  return squash(clone.textContent);
}

export function byIdIn(el: Element, id: string): Element | null {
  const root = el.getRootNode() as Document | ShadowRoot;
  return (root as Document).getElementById?.(id) ?? root.querySelector?.(`#${CSS.escape(id)}`) ?? null;
}

/** Preceding visible text in the same container (up to two blocks, stopping at the previous field) — the question for unlabeled fields. */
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
export function contextFor(el: Element): string {
  const legend = el.closest("fieldset")?.querySelector("legend");
  if (legend) return ownText(legend).slice(0, 80);
  const container = el.closest("section, [role=group], [role=region], div");
  const heading = container?.querySelector("h1, h2, h3, h4, [role=heading]");
  return heading ? ownText(heading).slice(0, 80) : "";
}

export function labelFor(element: FieldEl): { label: string; question: string } {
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

export function groupQuestion(group: HTMLInputElement[]): string {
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

export function optionText(input: HTMLInputElement): string {
  return squash((input.labels?.[0] ? ownText(input.labels[0]) : "") || input.closest("label")?.textContent || input.getAttribute("aria-label") || input.value);
}

// Radio groups are native radios (field.group) or ARIA radios (field.aria); these read both.
export const ariaChecked = (el: Element) => el.getAttribute("aria-checked") === "true";
export const ariaOptionText = (el: Element) => squash(el.getAttribute("aria-label") || el.textContent);
export function radioFirst(field: Field): HTMLElement { return field.aria ? field.element as HTMLElement : field.group![0]; }
export function radioQuestion(field: Field): string { return field.aria ? labelFor(field.element).question : groupQuestion(field.group!); }
export function radioChecked(field: Field): string {
  if (field.aria) { const c = field.aria.find(ariaChecked); return c ? ariaOptionText(c) : ""; }
  const checked = field.group!.find((g) => g.checked); return checked ? optionText(checked) : "";
}
export const radioTexts = (field: Field) => (field.aria ? field.aria.map(ariaOptionText) : field.group!.map(optionText));
export const radioRequired = (field: Field) => (field.aria ? field.element.getAttribute("aria-required") === "true" : field.group!.some((g) => g.required));

export function fieldId(el: Element): string {
  const existing = state.ids.get(el);
  if (existing) return existing;
  const id = `rjf-${++state.nextId}`;
  state.ids.set(el, id);
  return id;
}

export function comboboxOptions(input: FieldEl): string[] {
  const listId = (input.getAttribute("aria-controls") || input.getAttribute("aria-owns") || "").split(/\s+/)[0];
  const list = listId ? byIdIn(input, listId) : null;
  return list ? Array.from(list.querySelectorAll("[role=option]")).filter((o) => o.getAttribute("aria-disabled") !== "true")
    .map(optionLabel).filter(Boolean).slice(0, 120) : [];
}

/**
 * The label of a dropdown option as a person reads it: aria-label, else (when the option shows a label line
 * plus secondary text such as a stored code, "United States" over "US · +1") its first text block, else its text.
 */
export function optionLabel(option: Element): string {
  const aria = squash(option.getAttribute("aria-label"));
  if (aria) return aria;
  const ownText = Array.from(option.childNodes).some((n) => n.nodeType === 3 && squash(n.textContent));
  const parts = Array.from(option.children).map((c) => squash(c.textContent)).filter(Boolean);
  return !ownText && parts.length >= 2 ? parts[0] : squash(option.textContent);
}

/** Prompt text a dropdown shows while nothing is chosen ("Select One", "-- select --", "Choose…"). */
export function isPromptText(text: string): boolean {
  const t = squash(text);
  return !t || (t.length <= 40 && /^[-–—\s]*(select|choose|pick|please (select|choose)|none selected|no selection)\b/i.test(t));
}

/** The largest ancestor (up to 5 levels) that holds this control and no other form control: a custom select's wrapper. */
export function containerOf(el: Element): Element {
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

export const SINGLE_VALUE = "[class*='singleValue'], [class*='single-value'], [class*='single_value'], [class*='selectedValue'], [class*='selected-value']";

/** What a field shows as its value; for dropdowns that is the chosen option (react-select single value, button text…). */
export function shownValue(el: FieldEl): string {
  if (isSelect(el)) return el.selectedIndex >= 0 ? squash(el.options[el.selectedIndex]?.text) : "";
  if (isInput(el) || isTextarea(el)) {
    if (el.getAttribute("role") !== "combobox" && el.getAttribute("aria-autocomplete") !== "list") return el.value;
    const single = Array.from(containerOf(el).querySelectorAll(SINGLE_VALUE)).find((n) => !n.contains(el) && isVisible(n));
    return (single ? squash(single.textContent) : "") || el.value;
  }
  const text = squash(el.textContent);
  return isPromptText(text) ? "" : text;
}

// ----- Autopilot question classes -----

/** Safety class of a question. The old exclusion list still applies: anything it catches is at least "sensitive". */
export function verdictFor(signal: string, kind: string, autocomplete = ""): { qclass: QuestionClass; declaration?: DeclarationKind; intent?: string } {
  const ac = autocomplete.toLowerCase();
  const extra = /^cc-|\bcc-/.test(ac) ? " credit card" : /bday/.test(ac) ? " date of birth" : /one-time-code/.test(ac) ? " one-time code" : /password/.test(ac) ? " password" : "";
  const verdict = classifyQuestion(`${signal}${extra}`, kind);
  if (verdict.qclass === "normal" && excluded(`${signal}${extra}`)) return { qclass: "sensitive" };
  // Rules data (bundled + validated remote) can only add sensitivity, and gives a matching hint (intent).
  try { return withRules(signal, verdict); } catch { return verdict; }
}
export const verdictProps = (v: { qclass: QuestionClass; declaration?: DeclarationKind; intent?: string }) => ({ qclass: v.qclass, ...(v.declaration ? { declaration: v.declaration } : {}), ...(v.intent ? { intent: v.intent } : {}) });

/** A tick box or radio is usable when it, or its label, is visible (custom styles often hide the native box). */
export function boxVisible(input: HTMLInputElement): boolean {
  return isVisible(input) || Array.from(input.labels ?? []).some(isVisible);
}

// ---------- multi-page: Next / Continue ----------

/** Visible text / accessible name of a clickable control. */
export function controlText(el: HTMLElement): string {
  const value = isInput(el) ? el.value : "";
  return squash(el.innerText || value || el.getAttribute("aria-label") || el.getAttribute("title") || "").slice(0, 80);
}
