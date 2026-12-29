// Searchable dropdowns / autocompletes (ARIA combobox inputs, react-select style, Workday prompts, listbox buttons):
// types the value, waits for a listbox / role=option to appear, clicks the best option, verifies what the control shows.
// <input list=...> (datalist) takes the value directly. Chip / tag inputs ("Key skills") get one item at a time,
// committed with Enter (then blur if the page commits on blur), and count as filled only when the chips appear.
import type { MappingValue } from "../../shared/types";
import { readValue, type AnalyzedField } from "../FormAnalyzer";
import { blurElement, byIdIn, isInput, isVisible, normalize, pause, pointerClick, pressKey, squash, typeInto, setNativeValue } from "../dom";
import { chipsShow, chipTexts, isChipInput } from "./ReactInputHandler";
import { closestOption, searchTerms, type Unit } from "../options";
import { asText, type FieldHandler, type FillContext, type HandlerOutcome } from "./FieldHandler";

export class AutocompleteHandler implements FieldHandler {
  readonly name = "autocomplete";
  constructor(private readonly unitOf: (field: AnalyzedField) => Unit | undefined = () => undefined, private readonly pollMs = 40) {}
  canHandle(field: AnalyzedField): boolean { return field.kind === "combobox" || (field.kind === "text" && isChipInput(field.element)); }

  async fill(field: AnalyzedField, value: MappingValue, ctx: FillContext): Promise<HandlerOutcome> {
    const el = field.element;
    if (isInput(el) && isChipInput(el)) return this.fillChips(el, value, ctx);
    const text = Array.isArray(value) ? value[0] ?? "" : asText(value);
    if (!text) return { ok: false, reason: "empty value" };
    if (isInput(el) && el.list) {
      setNativeValue(el, text);
      return normalize(el.value) === normalize(text) ? { ok: true, written: text } : { ok: false, reason: "the site did not keep the value" };
    }
    const before = new Set(this.listboxes(el));
    let lastReason = "the dropdown showed no options";
    // Only the first term waits the full time: by the next one the page has already had its chance to load options.
    for (const [attempt, term] of (isInput(el) ? searchTerms(text) : [text]).entries()) {
      const wait = attempt ? Math.min(900, ctx.waitMs) : ctx.waitMs;
      if (isInput(el)) typeInto(el, term);
      else if (el.getAttribute("aria-expanded") !== "true") pointerClick(el);
      let options = await this.waitForOptions(el, before, wait);
      if (!options.length && isInput(el)) { pressKey(el, "ArrowDown"); options = await this.waitForOptions(el, before, Math.min(600, ctx.waitMs)); }
      if (!options.length) continue;
      const texts = options.map((o) => squash(o.getAttribute("aria-label") || o.textContent));
      const pick = closestOption(texts, typeof value === "boolean" ? value : text, this.unitOf(field)) ?? (term !== text ? closestOption(texts, term) : undefined);
      if (!pick) { lastReason = `no option matches "${text}"`; continue; }
      const option = options[pick.index];
      pointerClick(option);
      for (let waited = 0; waited <= 800; waited += this.pollMs) {
        const shown = normalize(readValue(field));
        const want = normalize(pick.text);
        if (shown && (shown === want || shown.includes(want) || option.getAttribute("aria-selected") === "true")) return { ok: true, written: pick.text };
        await pause(this.pollMs);
      }
      return { ok: false, reason: `couldn't confirm "${pick.text}" was chosen` };
    }
    this.close(el);
    return { ok: false, reason: lastReason };
  }

  /** One chip per item: type it, press Enter, blur if it is still in the box; verified by the chips, not the box. */
  private async fillChips(el: HTMLInputElement, value: MappingValue, ctx: FillContext): Promise<HandlerOutcome> {
    const items = (Array.isArray(value) ? value : asText(value).split(/\s*[,;\n]\s*/)).map((s) => squash(String(s))).filter(Boolean);
    if (!items.length) return { ok: false, reason: "empty value" };
    const settle = Math.max(this.pollMs, 20);
    for (const item of items) {
      if (chipTexts(el).some((c) => c === normalize(item) || c.startsWith(`${normalize(item)} `))) continue; // already a chip
      const before = new Set(this.listboxes(el));
      const count = chipTexts(el).length;
      typeInto(el, item);
      await pause(settle);
      pressKey(el, "Enter");
      await pause(settle);
      if (chipTexts(el).length <= count && el.value.trim()) {
        // Some chip inputs only take a suggestion: pick the matching one if a menu opened.
        const options = await this.waitForOptions(el, before, Math.min(ctx.waitMs, settle * 4));
        const pick = options.length ? closestOption(options.map((o) => squash(o.getAttribute("aria-label") || o.textContent)), item) : undefined;
        if (pick) { pointerClick(options[pick.index]); await pause(settle); }
      }
      if (chipTexts(el).length <= count && el.value.trim()) { blurElement(el); await pause(settle); el.focus({ preventScroll: true }); }
    }
    const missing = items.filter((item) => !chipsShow(el, item));
    if (el.value.trim() && missing.length) typeInto(el, ""); // never leave half-typed text behind
    if (el.ownerDocument.activeElement === el) blurElement(el);
    return missing.length ? { ok: false, reason: `chips not created for: ${missing.join(", ")}` } : { ok: true, written: items.join(", ") };
  }

  private listboxes(el: HTMLElement): HTMLElement[] {
    const doc = el.ownerDocument;
    const own = el.getRootNode() as Document | ShadowRoot;
    const scopes: Array<Document | ShadowRoot> = own === doc ? [doc] : [own, doc];
    return scopes.flatMap((s) => Array.from(s.querySelectorAll<HTMLElement>("[role=listbox]"))).filter(isVisible);
  }

  /** The control's own menu: aria-controls/aria-owns, else a listbox that appeared after opening, else one in its wrapper. */
  private menu(el: HTMLElement, before: Set<HTMLElement>): HTMLElement | undefined {
    for (const attr of ["aria-controls", "aria-owns"]) {
      for (const id of (el.getAttribute(attr) ?? "").split(/\s+/).filter(Boolean)) {
        const node = byIdIn(el, id) as HTMLElement | null;
        if (node && isVisible(node) && node.querySelector("[role=option]")) return node;
      }
    }
    const fresh = this.listboxes(el).filter((lb) => !before.has(lb) && lb.querySelector("[role=option]"));
    if (fresh.length) return fresh[0];
    const wrapper = el.closest("[data-af-combobox], [class*='select'], [data-automation-id^='formField'], div");
    return Array.from(wrapper?.querySelectorAll<HTMLElement>("[role=listbox]") ?? []).find((lb) => isVisible(lb) && lb.querySelector("[role=option]"));
  }

  private async waitForOptions(el: HTMLElement, before: Set<HTMLElement>, ms: number): Promise<HTMLElement[]> {
    let last = "";
    let stableSince = 0;
    for (let waited = 0; waited <= ms; waited += this.pollMs) {
      const menu = this.menu(el, before);
      const options = menu ? Array.from(menu.querySelectorAll<HTMLElement>("[role=option]")).filter((o) => isVisible(o) && o.getAttribute("aria-disabled") !== "true") : [];
      if (options.length) {
        const sig = options.map((o) => o.textContent).join("|");
        if (sig !== last) { last = sig; stableSince = waited; }
        else if (waited - stableSince >= this.pollMs * 2) return options;
      }
      await pause(this.pollMs);
    }
    const menu = this.menu(el, before);
    return menu ? Array.from(menu.querySelectorAll<HTMLElement>("[role=option]")).filter(isVisible) : [];
  }

  private close(el: HTMLElement): void {
    try { pressKey(el, "Escape"); if (isInput(el)) el.blur(); } catch { /* best effort */ }
  }
}
