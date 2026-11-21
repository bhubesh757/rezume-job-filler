// Rezume Job Filler — page engine (content script).
// Injected only when the user scans, fills or undoes from the side panel. It never submits forms,
// never clicks submit/next buttons, and never sends page values anywhere except back to the panel.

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
};

type Control = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
/** A field element: a native control, or an element-based combobox (e.g. div role="combobox"). */
type FieldEl = Control | HTMLElement;
type Field = { kind: FieldKind; element: FieldEl; group?: HTMLInputElement[] };
type StyleSnapshot = { outline: string; outlineOffset: string; boxShadow: string };
type OriginalValue = { value: string; filledValue: string; checkedId?: string };
type ContentState = {
  fields: Map<string, Field>;
  ids: WeakMap<Element, string>;
  originals: Map<string, OriginalValue>;
  highlights: Map<string, StyleSnapshot>;
  nextId: number;
  installed: boolean;
};

interface ChromeContentApi {
  runtime: {
    onMessage: { addListener(listener: (message: Record<string, unknown>, sender: unknown, respond: (value: unknown) => void) => boolean | void): void };
  };
}

(function installAutofillContentScript() {
const chromeApi = (globalThis as typeof globalThis & { chrome?: ChromeContentApi }).chrome;
const pageWindow = window as Window & { __rezumeAutofillState?: ContentState };
const state: ContentState = pageWindow.__rezumeAutofillState ?? (pageWindow.__rezumeAutofillState = {
  fields: new Map(), ids: new WeakMap(), originals: new Map(), highlights: new Map(), nextId: 0, installed: false,
});

// Sensitive, legal, demographic and consent questions are never scanned or filled.
const EXCLUDED = /password|passwd|passcode|\bssn\b|social.?security|national.?id|national.?insurance|aadhaa?r|\bpan\b.?(card|number)|passport|government.?id|tax.?id|credit.?card|card.?number|cvv|payment|bank.?account|routing.?number|iban|\brace\b|ethnic|gender|pronoun|sexual.?orientation|disabilit|veteran|military.?status|religio|date.?of.?birth|birth.?date|\bdob\b|\bage\b|marital|citizenship|visa|work.?(permit|authori[sz]ation)|authori[sz]ed to work|legally (authori[sz]ed|eligible)|sponsor(ship)?|criminal|convict|felony|background.?check|demographic|self.?identif|consent|captcha|recaptcha|hcaptcha|i (agree|accept|acknowledge|certify|confirm)|agree to|terms.?(and|&).?conditions|privacy.?policy|salary.?history|current.?(salary|compensation)|previous.?(salary|compensation)/i;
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
  const labels = isControl(element) && element.labels ? Array.from(element.labels) : [];
  for (const label of labels) parts.push(ownText(label));
  const labelledBy = element.getAttribute("aria-labelledby");
  if (labelledBy) for (const id of labelledBy.split(/\s+/)) { const node = byIdIn(element, id); if (node) parts.push(ownText(node)); }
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

function fieldId(el: Element): string {
  const existing = state.ids.get(el);
  if (existing) return existing;
  const id = `rjf-${++state.nextId}`;
  state.ids.set(el, id);
  return id;
}

function comboboxOptions(input: FieldEl): string[] {
  const listId = input.getAttribute("aria-controls") || input.getAttribute("aria-owns");
  const list = listId ? byIdIn(input, listId) : null;
  return list ? Array.from(list.querySelectorAll("[role=option]")).map((o) => squash(o.textContent)).filter(Boolean).slice(0, 120) : [];
}

function scan(): Descriptor[] {
  clearHighlights();
  state.fields.clear();
  if (scannedByParent()) return [];
  const out: Descriptor[] = [];
  const radiosByGroup = new Map<string, HTMLInputElement[]>();

  for (const root of roots()) {
    for (const element of Array.from(root.querySelectorAll<Control>("input, textarea, select"))) {
      const type = isInput(element) ? element.type.toLowerCase() : isSelect(element) ? "select" : "textarea";
      if (BUTTONISH.has(type) || element.disabled || !isVisible(element)) continue;
      if (!(isSelect(element)) && element.readOnly && element.getAttribute("role") !== "combobox") continue;
      if (type === "radio") {
        const key = `${element.form ? fieldId(element.form) : "page"}:${element.name || fieldId(element)}`;
        radiosByGroup.set(key, [...(radiosByGroup.get(key) ?? []), element as HTMLInputElement]);
        continue;
      }
      const { label, question } = labelFor(element);
      const signal = `${type} ${element.getAttribute("name") ?? ""} ${element.id} ${element.getAttribute("autocomplete") ?? ""} ${label}`;
      if (excluded(signal)) continue;
      if (type === "checkbox") continue; // checkboxes are consent/preferences far more often than answers: never auto-filled
      const kind: FieldKind = isSelect(element) ? "select" : isTextarea(element) ? "textarea"
        : element.getAttribute("role") === "combobox" || element.getAttribute("aria-autocomplete") === "list" ? "combobox" : "text";
      const id = fieldId(element);
      state.fields.set(id, { kind, element });
      out.push({
        id, label, question, context: contextFor(element), inputType: kind === "text" ? type : kind, kind,
        required: element.required || element.getAttribute("aria-required") === "true" || /\*\s*$/.test(question),
        autocomplete: element.getAttribute("autocomplete") ?? undefined,
        name: element.getAttribute("name") || undefined,
        placeholder: element.getAttribute("placeholder") ?? undefined,
        options: isSelect(element)
          ? Array.from(element.options).filter((o) => o.value !== "" && !o.disabled).map((o) => squash(o.text)).filter(Boolean).slice(0, 300)
          : kind === "combobox" ? comboboxOptions(element) : undefined,
        ...(!isSelect(element) && element.maxLength > 0 ? { maxLength: element.maxLength } : {}),
        hasValue: isSelect(element) ? Boolean(element.value) && element.selectedIndex > 0 : Boolean(element.value.trim()),
      });
    }
  }

  for (const root of roots()) {
    for (const box of Array.from(root.querySelectorAll<HTMLElement>("[role=combobox]"))) {
      if (isControl(box) || box.querySelector("input, select, textarea") || !isVisible(box) || box.getAttribute("aria-disabled") === "true") continue;
      const { label, question } = labelFor(box);
      if (excluded(`combobox ${box.id} ${label}`)) continue;
      const id = fieldId(box);
      state.fields.set(id, { kind: "combobox", element: box });
      out.push({ id, label, question, context: contextFor(box), inputType: "combobox", kind: "combobox", required: box.getAttribute("aria-required") === "true",
        options: comboboxOptions(box), hasValue: Boolean(squash(box.textContent)) });
    }
  }

  for (const group of radiosByGroup.values()) {
    const question = groupQuestion(group);
    const signal = `radio ${group[0].name} ${question} ${group.map(optionText).join(" ")}`;
    if (excluded(signal)) continue;
    const id = fieldId(group[0]);
    state.fields.set(id, { kind: "radio", element: group[0], group });
    out.push({
      id, label: [question, group[0].name].filter(Boolean).join(" · "), question, context: contextFor(group[0]), inputType: "radio", kind: "radio",
      required: group.some((g) => g.required), name: group[0].name || undefined, options: group.map(optionText), hasValue: group.some((g) => g.checked),
    });
  }
  return out;
}

// ---------- writing values ----------

const pause = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));
const normalize = (value: string) => value.normalize("NFKC").toLocaleLowerCase().replace(/\s+/g, " ").trim();

/** Sets a value the way a person typing would, so framework-controlled inputs keep it. */
function setNativeValue(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const view = viewOf(element) as Window & typeof globalThis;
  const proto = element instanceof view.HTMLTextAreaElement ? view.HTMLTextAreaElement.prototype : view.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  element.focus({ preventScroll: true });
  if (setter) setter.call(element, value); else element.value = value;
  element.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
  element.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
  element.dispatchEvent(new Event("blur", { bubbles: false }));
  element.blur();
}

function selectOption(select: HTMLSelectElement, value: string): void {
  const target = normalize(value);
  const option = Array.from(select.options).find((o) => normalize(o.text) === target || normalize(o.value) === target);
  if (!option) throw new Error("No matching option was found.");
  const view = viewOf(select) as Window & typeof globalThis;
  const setter = Object.getOwnPropertyDescriptor(view.HTMLSelectElement.prototype, "value")?.set;
  if (setter) setter.call(select, option.value); else select.value = option.value;
  select.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
  select.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
}

async function chooseCombobox(input: FieldEl, value: string): Promise<void> {
  if (isSelect(input)) return selectOption(input, value);
  if (!isControl(input)) {
    input.click();
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    await pause(150);
  } else setNativeValue(input as HTMLInputElement, value);
  input.focus({ preventScroll: true });
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  await pause(180);
  const listId = input.getAttribute("aria-controls") || input.getAttribute("aria-owns");
  const scope: ParentNode = (listId ? byIdIn(input, listId) : null) ?? (input.getRootNode() as Document | ShadowRoot);
  const options = Array.from(scope.querySelectorAll<HTMLElement>("[role=option]")).filter(isVisible);
  const target = normalize(value);
  const match = options.find((o) => normalize(o.textContent ?? "") === target) ?? options.find((o) => normalize(o.textContent ?? "").startsWith(target));
  if (!match) throw new Error("No matching option appeared in the list.");
  match.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  match.click();
  await pause(60);
}

function currentValue(field: Field): string {
  if (field.kind === "radio") { const checked = field.group!.find((g) => g.checked); return checked ? optionText(checked) : ""; }
  if (isSelect(field.element)) return field.element.selectedIndex >= 0 ? squash(field.element.options[field.element.selectedIndex]?.text) : "";
  if (!isControl(field.element)) return squash(field.element.textContent);
  return field.element.value;
}

async function writeField(field: Field, value: string): Promise<void> {
  if (field.kind === "radio") {
    const target = normalize(value);
    const radio = field.group!.find((g) => normalize(optionText(g)) === target) ?? field.group!.find((g) => normalize(g.value) === target);
    if (!radio) throw new Error("No matching choice was found.");
    if (!radio.checked) radio.click();
    return;
  }
  if (field.kind === "select" && isSelect(field.element)) return selectOption(field.element, value);
  if (field.kind === "combobox") return chooseCombobox(field.element, value);
  setNativeValue(field.element as HTMLInputElement | HTMLTextAreaElement, value);
}

function verified(field: Field, value: string): boolean {
  const now = normalize(currentValue(field));
  const want = normalize(value);
  return field.kind === "combobox" ? now.includes(want) || want.includes(now) && now.length > 0 : now === want;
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

// ---------- fill / undo / capture ----------

async function fill(items: Array<{ fieldId: string; value: string }>, final = true) {
  const results: Array<{ fieldId: string; ok: boolean; reason?: string }> = [];
  for (const item of items) {
    const field = state.fields.get(item.fieldId);
    if (!field || !field.element.isConnected || !isVisible(field.kind === "radio" ? field.group![0] : field.element)) {
      results.push({ fieldId: item.fieldId, ok: false, reason: "Field is no longer available on the page." });
      continue;
    }
    if (!item.value.trim()) { results.push({ fieldId: item.fieldId, ok: false, reason: "The reviewed value is empty." }); continue; }
    const anchor = field.kind === "radio" ? field.group![0] : field.element;
    anchor.scrollIntoView({ block: "center", inline: "nearest", behavior: "auto" });
    await moveGuideTo(anchor);
    const original = currentValue(field);
    const checkedId = field.kind === "radio" ? field.group!.find((g) => g.checked)?.value : undefined;
    try {
      await writeField(field, item.value);
      await pause(60);
      if (!verified(field, item.value)) throw new Error("The site did not keep the new value.");
      state.originals.set(item.fieldId, { value: original, filledValue: currentValue(field), checkedId });
      results.push({ fieldId: item.fieldId, ok: true });
      markGuide(true);
    } catch (error) {
      try { if (field.kind !== "radio" && original !== currentValue(field)) await writeField(field, original); } catch { /* leave as is */ }
      results.push({ fieldId: item.fieldId, ok: false, reason: error instanceof Error ? error.message : "Could not verify the value." });
      markGuide(false);
    }
    await pause(reduceMotion() ? 0 : 120);
  }
  if (!final) return { results, undoAvailable: state.originals.size };
  return { results, ...finishFill(results) };
}

/** Ends a fill run: parks the view on the first required field still empty (or the first filled one). */
function finishFill(results: Array<{ fieldId: string; ok: boolean }> = []) {
  removeGuide();
  const scanned = [...state.fields.entries()];
  const next = scanned.find(([, f]) => (f.kind === "radio" ? f.group!.some((g) => g.required) : (isControl(f.element) && f.element.required) || f.element.getAttribute("aria-required") === "true") && !currentValue(f).trim());
  const firstOk = results.find((r) => r.ok);
  const target = next?.[1] ?? (firstOk ? state.fields.get(firstOk.fieldId) : undefined);
  (target?.kind === "radio" ? target.group![0] : target?.element)?.scrollIntoView({ block: "center", behavior: reduceMotion() ? "auto" : "smooth" });
  const nextLabel = next ? (next[1].kind === "radio" ? groupQuestion(next[1].group!) : labelFor(next[1].element).question) : undefined;
  return { undoAvailable: state.originals.size, nextRequiredLabel: nextLabel?.slice(0, 80) };
}

/** Scrolls to a field, outlines it briefly and focuses it so the user can answer it. */
function focusField(fieldId: string): boolean {
  const field = state.fields.get(fieldId);
  const el = field ? (field.kind === "radio" ? field.group![0] : field.element) : undefined;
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

async function undo() {
  const results: Array<{ fieldId: string; ok: boolean; reason?: string }> = [];
  for (const [id, original] of state.originals) {
    const field = state.fields.get(id);
    if (!field?.element.isConnected) { results.push({ fieldId: id, ok: false, reason: "Field is no longer available." }); continue; }
    if (normalize(currentValue(field)) !== normalize(original.filledValue)) {
      results.push({ fieldId: id, ok: false, reason: "Field changed after filling; left it untouched." });
      continue;
    }
    try {
      if (field.kind === "radio") {
        const previous = field.group!.find((g) => g.value === original.checkedId);
        if (previous) previous.click(); else field.group!.forEach((g) => { g.checked = false; g.dispatchEvent(new Event("change", { bubbles: true })); });
      } else if (isSelect(field.element)) {
        const view = viewOf(field.element) as Window & typeof globalThis;
        const opt = Array.from(field.element.options).find((o) => squash(o.text) === original.value) ?? field.element.options[0];
        Object.getOwnPropertyDescriptor(view.HTMLSelectElement.prototype, "value")?.set?.call(field.element, opt?.value ?? "");
        field.element.dispatchEvent(new Event("change", { bubbles: true }));
      } else setNativeValue(field.element as HTMLInputElement | HTMLTextAreaElement, original.value);
      results.push({ fieldId: id, ok: true });
    } catch (error) {
      results.push({ fieldId: id, ok: false, reason: error instanceof Error ? error.message : "Could not restore this field." });
    }
  }
  state.originals.clear();
  return results;
}

/** Answers the user typed on this page (non-sensitive, scanned fields only), for "Remember answers". */
function capture() {
  return [...state.fields.entries()]
    .map(([id, field]) => {
      const question = field.kind === "radio" ? groupQuestion(field.group!) : labelFor(field.element).question;
      return { fieldId: id, question: question.slice(0, 200), kind: field.kind, value: currentValue(field).slice(0, 2000) };
    })
    .filter((item) => item.question && item.value.trim() && !excluded(item.question));
}

// ---------- highlights ----------

function snapshot(el: HTMLElement): StyleSnapshot { return { outline: el.style.outline, outlineOffset: el.style.outlineOffset, boxShadow: el.style.boxShadow }; }

function clearHighlights() {
  for (const [id, original] of state.highlights) {
    const field = state.fields.get(id);
    const el = (field?.kind === "radio" ? field.group![0].closest("fieldset, [role=radiogroup], div") : field?.element) as HTMLElement | null | undefined;
    if (el) { el.style.outline = original.outline; el.style.outlineOffset = original.outlineOffset; el.style.boxShadow = original.boxShadow; }
  }
  state.highlights.clear();
}

function highlight(items: Array<{ fieldId: string; confidence: number; selected: boolean }>) {
  clearHighlights();
  for (const item of items) {
    const field = state.fields.get(item.fieldId);
    const el = (field?.kind === "radio" ? field.group![0].closest("fieldset, [role=radiogroup], div") : field?.element) as HTMLElement | null | undefined;
    if (!el || !isVisible(el)) continue;
    state.highlights.set(item.fieldId, snapshot(el));
    const strong = item.confidence >= 0.9 && item.selected;
    el.style.setProperty("outline", `2px solid ${strong ? "#20735a" : "#b47d20"}`, "important");
    el.style.setProperty("outline-offset", "2px", "important");
    el.style.setProperty("box-shadow", `0 0 0 4px ${strong ? "rgba(32,115,90,.12)" : "rgba(180,125,32,.14)"}`, "important");
  }
}

// ---------- messaging ----------

if (!state.installed && chromeApi?.runtime?.onMessage) {
  state.installed = true;
  chromeApi.runtime.onMessage.addListener((message, _sender, respond) => {
    const type = String(message.type);
    if (type === "RJF_SCAN_PAGE") {
      if (scannedByParent()) { respond({ ok: true, fields: [], pageTitle: document.title.slice(0, 120) }); return false; }
      void (window === window.top && message.reveal !== false ? revealWholePage() : Promise.resolve())
        .catch(() => undefined)
        .then(() => respond({ ok: true, fields: scan(), pageTitle: document.title.slice(0, 120) }));
      return true;
    }
    if (type === "RJF_HIGHLIGHT_FIELDS") {
      highlight(Array.isArray(message.fields) ? message.fields as Array<{ fieldId: string; confidence: number; selected: boolean }> : []);
      respond({ ok: true });
      return false;
    }
    if (type === "RJF_CLEAR_HIGHLIGHTS") { clearHighlights(); respond({ ok: true }); return false; }
    if (type === "RJF_FILL_FIELDS") {
      const fields = Array.isArray(message.fields) ? message.fields as Array<{ fieldId: string; value: string }> : [];
      void fill(fields, message.final !== false).then((response) => respond({ ok: true, ...response }), () => respond({ ok: false, error: "Filling stopped unexpectedly." }));
      return true;
    }
    if (type === "RJF_FINISH_FILL") { respond({ ok: true, ...finishFill() }); return false; }
    if (type === "RJF_FOCUS_FIELD") { respond({ ok: focusField(String(message.fieldId ?? "")) }); return false; }
    if (type === "RJF_UNDO_FIELDS") { void undo().then((results) => respond({ ok: true, results })); return true; }
    if (type === "RJF_CAPTURE_ANSWERS") { respond({ ok: true, answers: capture() }); return false; }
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
