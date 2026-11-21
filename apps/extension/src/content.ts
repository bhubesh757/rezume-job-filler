type Descriptor = {
  id: string;
  label: string;
  inputType: string;
  required: boolean;
  autocomplete?: string;
  name?: string;
  placeholder?: string;
  options?: string[];
  hasValue: boolean;
};

type StyleSnapshot = { outline: string; outlineOffset: string; boxShadow: string };
type OriginalValue = { value: string; filledValue: string; checked?: boolean; filledChecked?: boolean };
type ContentState = {
  elements: Map<string, HTMLElement>;
  ids: WeakMap<HTMLElement, string>;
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
const state = pageWindow.__rezumeAutofillState ?? (pageWindow.__rezumeAutofillState = {
  elements: new Map(),
  ids: new WeakMap(),
  originals: new Map(),
  highlights: new Map(),
  nextId: 0,
  installed: false,
});

const EXCLUDED = /password|passwd|passcode|ssn|social.?security|national.?id|passport|government.?id|tax.?id|credit.?card|payment|bank.?account|routing.?number|race|ethnic|gender|sexual.?orientation|disabilit|veteran|military|religion|date.?of.?birth|birth.?date|\bage\b|citizenship|visa|work.?authori[sz]ation|sponsor(ship)?|criminal|conviction|background.?check|demographic|consent|captcha|recaptcha|hcaptcha|agree|affirm|legal.?name|terms.?and.?conditions|privacy.?policy/i;

function isVisible(element: HTMLElement): boolean {
  if (!element.isConnected || element.hidden) return false;
  const style = window.getComputedStyle(element);
  return style.display !== "none" && style.visibility !== "hidden" && style.visibility !== "collapse" && element.getClientRects().length > 0;
}

/** Label text without the text of controls nested inside it (e.g. a wrapped <select>'s options). */
function ownLabelText(label: HTMLLabelElement): string {
  const clone = label.cloneNode(true) as HTMLElement;
  clone.querySelectorAll("select, option, input, textarea, button").forEach((node) => node.remove());
  return clone.textContent ?? "";
}

function labelFor(element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement): string {
  const parts: string[] = [];
  if (element.labels) parts.push(...Array.from(element.labels, ownLabelText));
  const labelledBy = element.getAttribute("aria-labelledby");
  if (labelledBy) {
    for (const id of labelledBy.split(/\s+/)) {
      const labelled = document.getElementById(id);
      if (labelled) parts.push(labelled.innerText);
    }
  }
  for (const attr of ["aria-label", "placeholder", "name", "id"]) {
    const text = element.getAttribute(attr);
    if (text) parts.push(text);
  }
  const parentLabel = element.closest("label");
  if (parentLabel) parts.push(ownLabelText(parentLabel));
  return [...new Set(parts.map((text) => text.replace(/\s+/g, " ").trim()).filter(Boolean))].join(" · ").slice(0, 240);
}

function excluded(element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, label: string): boolean {
  const type = element instanceof HTMLInputElement ? element.type.toLowerCase() : element instanceof HTMLSelectElement ? "select" : "textarea";
  const signal = `${type} ${element.name} ${element.id} ${element.getAttribute("autocomplete") ?? ""} ${element.getAttribute("aria-label") ?? ""} ${label}`;
  return EXCLUDED.test(signal) || type === "password" || type === "hidden" || type === "file" || type === "checkbox" || type === "radio" || type === "submit" || type === "button" || type === "image";
}

function fieldId(element: HTMLElement): string {
  const existing = state.ids.get(element);
  if (existing) return existing;
  const id = `rjf-field-${++state.nextId}`;
  state.ids.set(element, id);
  state.elements.set(id, element);
  return id;
}

function controls(): Array<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement> {
  return Array.from(document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>("input, textarea, select"));
}

function scan(): Descriptor[] {
  clearHighlights();
  return controls().flatMap((element) => {
    const html = element as HTMLElement;
    if (!isVisible(html) || element.disabled || (!(element instanceof HTMLSelectElement) && element.readOnly)) return [];
    const label = labelFor(element);
    if (excluded(element, label)) return [];
    const id = fieldId(html);
    const options = element instanceof HTMLSelectElement
      ? Array.from(element.options).filter((option) => option.value && !option.disabled).map((option) => option.text.trim()).filter(Boolean).slice(0, 80)
      : undefined;
    return [{
      id,
      label,
      inputType: element instanceof HTMLInputElement ? element.type.toLowerCase() : element instanceof HTMLSelectElement ? "select" : "textarea",
      required: element.required || element.getAttribute("aria-required") === "true",
      autocomplete: element.getAttribute("autocomplete") ?? undefined,
      name: element.name || undefined,
      placeholder: element.getAttribute("placeholder") ?? undefined,
      options,
      hasValue: element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement
        ? Boolean(element.value.trim())
        : Boolean((element as HTMLSelectElement).value),
    }];
  });
}

function snapshotStyle(element: HTMLElement): StyleSnapshot {
  return {
    outline: element.style.outline,
    outlineOffset: element.style.outlineOffset,
    boxShadow: element.style.boxShadow,
  };
}

function restoreStyle(element: HTMLElement, original: StyleSnapshot) {
  element.style.outline = original.outline;
  element.style.outlineOffset = original.outlineOffset;
  element.style.boxShadow = original.boxShadow;
}

function clearHighlights() {
  for (const [id, original] of state.highlights) {
    const element = state.elements.get(id);
    if (element?.isConnected) restoreStyle(element, original);
  }
  state.highlights.clear();
}

function highlight(items: Array<{ fieldId: string; confidence: number; selected: boolean }>) {
  clearHighlights();
  for (const item of items) {
    const element = state.elements.get(item.fieldId);
    if (!element || !isVisible(element)) continue;
    const original = snapshotStyle(element);
    state.highlights.set(item.fieldId, original);
    const color = item.confidence >= 0.9 ? (item.selected ? "#20735a" : "#b47d20") : "#b47d20";
    element.style.setProperty("outline", `2px solid ${color}`, "important");
    element.style.setProperty("outline-offset", "2px", "important");
    element.style.setProperty("box-shadow", `0 0 0 4px ${item.confidence >= 0.9 ? "rgba(32,115,90,.12)" : "rgba(180,125,32,.14)"}`, "important");
  }
}

function writeValue(element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string): void {
  if (element instanceof HTMLSelectElement) {
    const target = normalize(value);
    const option = Array.from(element.options).find((entry) => normalize(entry.value) === target || normalize(entry.text) === target);
    if (!option) throw new Error("No matching select option was found.");
    element.value = option.value;
  } else {
    const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
    if (setter) setter.call(element, value);
    else element.value = value;
  }
  element.dispatchEvent(new Event("input", { bubbles: true }));
  element.dispatchEvent(new Event("change", { bubbles: true }));
}

function normalize(value: string): string {
  return value.toLocaleLowerCase().normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

const pause = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

/** The page itself plus any large inner scroll area (many application sites scroll the form inside a panel). */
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

/**
 * Scrolls through the whole page (and large inner scroll areas) so lazily rendered sections load,
 * then returns to where the user was. Bounded in steps and time; never clicks anything.
 */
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
      if (isWindow) window.scrollTo({ top: Math.min(max, top + viewport * 0.9), behavior: "auto" });
      else el.scrollTo({ top: Math.min(max, top + viewport * 0.9), behavior: "auto" });
      await pause(120);
    }
    if (isWindow) window.scrollTo({ top: start, behavior: "auto" }); else el.scrollTo({ top: start, behavior: "auto" });
  }
  await pause(80);
}

const reduceMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

/** Brings a field into view so the user can watch each value being filled anywhere on the page. */
async function showField(element: HTMLElement) {
  element.scrollIntoView({ block: "center", inline: "nearest", behavior: "auto" });
  await pause(reduceMotion() ? 20 : 90);
}

async function fill(items: Array<{ fieldId: string; value: string }>) {
  const results: Array<{ fieldId: string; ok: boolean; reason?: string }> = [];
  for (const item of items) {
    const element = state.elements.get(item.fieldId);
    if (element && isVisible(element)) await showField(element);
    if (!element || !isVisible(element)) {
      results.push({ fieldId: item.fieldId, ok: false, reason: "Field is no longer available on the page." });
      continue;
    }
    if (!(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) || element.disabled || (!(element instanceof HTMLSelectElement) && element.readOnly)) {
      results.push({ fieldId: item.fieldId, ok: false, reason: "Field is not a supported editable control." });
      continue;
    }
    const label = labelFor(element);
    if (excluded(element, label) || !item.value.trim()) {
      results.push({ fieldId: item.fieldId, ok: false, reason: "Field is excluded or the reviewed value is empty." });
      continue;
    }
    const originalValue = element.value;
    try {
      writeValue(element, item.value);
      await new Promise((resolve) => window.setTimeout(resolve, 50));
      const verified = normalize(element.value) === normalize(item.value);
      if (!verified) throw new Error("The site did not keep the new value.");
      state.originals.set(item.fieldId, { value: originalValue, filledValue: element.value });
      results.push({ fieldId: item.fieldId, ok: true });
    } catch (error) {
      try { writeValue(element, originalValue); } catch { /* leave the user's previous value untouched when restoration is not accepted */ }
      results.push({ fieldId: item.fieldId, ok: false, reason: error instanceof Error ? error.message : "Could not verify the value." });
    }
  }
  // Finish on the first required field that is still empty, so the user knows where to continue.
  const nextRequired = controls().find((el) => isVisible(el) && !el.disabled && (el.required || el.getAttribute("aria-required") === "true") && !el.value.trim());
  const firstFilled = results.find((r) => r.ok) ? state.elements.get(results.find((r) => r.ok)!.fieldId) : undefined;
  const target = nextRequired ?? firstFilled;
  if (target) target.scrollIntoView({ block: "center", behavior: reduceMotion() ? "auto" : "smooth" });
  return { results, undoAvailable: state.originals.size, nextRequiredLabel: nextRequired ? labelFor(nextRequired).split(" · ")[0].slice(0, 80) : undefined };
}

function undo() {
  const results: Array<{ fieldId: string; ok: boolean; reason?: string }> = [];
  for (const [id, original] of state.originals) {
    const element = state.elements.get(id);
    if (!element?.isConnected || !(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement)) {
      results.push({ fieldId: id, ok: false, reason: "Field is no longer available." });
      continue;
    }
    if (element.value !== original.filledValue) {
      results.push({ fieldId: id, ok: false, reason: "Field changed after filling; left it untouched." });
      continue;
    }
    try {
      writeValue(element, original.value);
      results.push({ fieldId: id, ok: element.value === original.value, reason: element.value === original.value ? undefined : "The site did not accept the original value." });
    } catch (error) {
      results.push({ fieldId: id, ok: false, reason: error instanceof Error ? error.message : "Could not restore this field." });
    }
  }
  state.originals.clear();
  return results;
}

if (chromeApi?.runtime && !state.installed) {
  state.installed = true;
  chromeApi.runtime.onMessage.addListener((message, _sender, respond) => {
    const type = message.type;
    if (type === "RJF_SCAN_PAGE") {
      // Scroll the whole page first so lazily loaded sections are included, then scan everything.
      void revealWholePage()
        .catch(() => undefined)
        .then(() => respond({ ok: true, fields: scan(), pageTitle: document.title.slice(0, 120) }));
      return true;
    }
    if (type === "RJF_HIGHLIGHT_FIELDS") {
      const fields = Array.isArray(message.fields) ? message.fields as Array<{ fieldId: string; confidence: number; selected: boolean }> : [];
      highlight(fields);
      respond({ ok: true });
      return false;
    }
    if (type === "RJF_CLEAR_HIGHLIGHTS") {
      clearHighlights();
      respond({ ok: true });
      return false;
    }
    if (type === "RJF_FILL_FIELDS") {
      const fields = Array.isArray(message.fields) ? message.fields as Array<{ fieldId: string; value: string }> : [];
      void fill(fields).then((response) => respond({ ok: true, ...response }));
      return true;
    }
    if (type === "RJF_UNDO_FIELDS") {
      respond({ ok: true, results: undo() });
      return false;
    }
    return false;
  });
}
})();

