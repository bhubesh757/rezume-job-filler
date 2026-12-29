// FormAnalyzer: lists the fillable fields of the current step as FieldDescriptors (CONTRACTS.md) and keeps a live
// registry field_id -> element(s) so fill / validate / fingerprint work on the same fields. Discovery logic adapted
// from the owner's engine/scan.ts (shadow DOM + same-origin frames, radio groups, ARIA comboboxes, hidden file inputs).
import type { FieldDescriptor, HtmlType } from "../shared/types";
import type { CompanyAdapter } from "../adapters/base";
import { groupQuestion, isInput, isSelect, isTextarea, isVisible, labelOf, optionText, ownText, queryAllDeep, roots, sectionFor, squash, byIdIn } from "./dom";
import { sha256Hex } from "./crypto";

export type FieldKind = "text" | "textarea" | "select" | "radio" | "checkbox" | "combobox" | "file";

export interface AnalyzedField {
  descriptor: FieldDescriptor;
  kind: FieldKind;
  /** The control; for a radio / checkbox group, its first box. */
  element: HTMLElement;
  group?: HTMLInputElement[];
  /** Raw attributes, for adapter hints and the classifier. */
  attrs: { id: string; name: string; automationId: string; autocomplete: string };
}

const TEXT_TYPES: Record<string, HtmlType> = { text: "text", email: "email", tel: "tel", url: "url", number: "number", date: "date", "datetime-local": "date", month: "date", "": "text" };
const SKIP_TYPES = new Set(["hidden", "submit", "button", "reset", "image", "password", "search", "range", "color"]);
const PROMPT = /^[-–—\s]*(select|choose|pick|please (select|choose)|none selected|--)/i;

/** "Email *", "Resume/CV✱", "Phone (required)" */
export const REQUIRED_MARK = /(\s*[*✱]|\s*\(required\))\s*$/i;
export const stripRequired = (label: string): string => label.replace(REQUIRED_MARK, "").trim();

export function isPromptOption(o: HTMLOptionElement): boolean {
  return o.value === "" || PROMPT.test(squash(o.text));
}

export class FormAnalyzer {
  private ids = new WeakMap<Element, string>();
  private scanUsed = new Set<string>();
  private next = 0;
  private registry = new Map<string, AnalyzedField>();

  constructor(private readonly doc: Document = document) {}

  /** Lists the fields of the current step (visible ones; file inputs and boxes count when their label is visible). */
  analyze(adapter?: CompanyAdapter): AnalyzedField[] {
    const root = adapter ? adapter.formRoot(this.doc) : this.doc;
    const scopes = this.scopesOf(root);
    const out: AnalyzedField[] = [];
    const radios = new Map<string, HTMLInputElement[]>();
    const boxes = new Map<string, HTMLInputElement[]>();
    this.registry = new Map();
    this.scanUsed = new Set();

    for (const scope of scopes) {
      for (const el of Array.from(scope.querySelectorAll<HTMLElement>("input, textarea, select"))) {
        const control = el as HTMLInputElement;
        if (control.disabled) continue;
        const type = isInput(el) ? (el.getAttribute("type") ?? "text").toLowerCase() : isSelect(el) ? "select" : "textarea";
        if (SKIP_TYPES.has(type)) continue;
        if (type === "radio" || type === "checkbox") {
          if (!this.boxShown(control)) continue;
          const key = `${control.form ? this.formKey(control.form) : "page"}:${control.name || `#${this.boxKey(control)}`}`;
          const map = type === "radio" ? radios : boxes;
          map.set(key, [...(map.get(key) ?? []), control]);
          continue;
        }
        if (type === "file") {
          if (!isVisible(el) && !this.fileFrontVisible(control)) continue;
          out.push(this.build(el, "file", "file"));
          continue;
        }
        if (!isVisible(el)) continue;
        if (isSelect(el)) { out.push(this.build(el, "select", "select")); continue; }
        if (isTextarea(el)) { out.push(this.build(el, "textarea", "textarea")); continue; }
        const combo = el.getAttribute("role") === "combobox" || el.getAttribute("aria-autocomplete") === "list" || el.hasAttribute("list");
        if (combo) { out.push(this.build(el, "combobox", "combobox")); continue; }
        out.push(this.build(el, "text", TEXT_TYPES[type] ?? "text"));
      }
      // Element-based dropdowns: div role=combobox and listbox buttons (Workday).
      for (const box of Array.from(scope.querySelectorAll<HTMLElement>("[role=combobox], button[aria-haspopup=listbox]"))) {
        if (isInput(box) || isSelect(box) || isTextarea(box) || box.querySelector("input, select, textarea")) continue;
        if (!isVisible(box) || box.getAttribute("aria-disabled") === "true" || (box as HTMLButtonElement).disabled) continue;
        if (box.parentElement?.closest("[role=combobox]")) continue;
        out.push(this.build(box, "combobox", "combobox"));
      }
    }
    for (const group of radios.values()) out.push(this.buildGroup(group, "radio"));
    for (const group of boxes.values()) out.push(this.buildGroup(group, "checkbox"));
    for (const f of out) this.registry.set(f.descriptor.field_id, f);
    return out;
  }

  get(fieldId: string): AnalyzedField | undefined { return this.registry.get(fieldId); }
  fields(): AnalyzedField[] { return [...this.registry.values()]; }

  private scopesOf(root: ParentNode): Array<Document | ShadowRoot | Element> {
    if (root === this.doc) return roots(this.doc);
    const out: Array<Document | ShadowRoot | Element> = [root as Element];
    for (const el of Array.from((root as Element).querySelectorAll("*"))) if (el.shadowRoot) out.push(el.shadowRoot);
    return out;
  }

  private boxShown(input: HTMLInputElement): boolean {
    return isVisible(input) || Array.from(input.labels ?? []).some(isVisible) || Boolean(input.closest("label") && isVisible(input.closest("label")!));
  }

  private fileFrontVisible(input: HTMLInputElement): boolean {
    if (Array.from(input.labels ?? []).some(isVisible)) return true;
    let node = input.parentElement;
    for (let d = 0; node && d < 3 && !node.matches("form, body"); d += 1, node = node.parentElement) {
      if (isVisible(node) && /upload|attach|browse|drop|resume|résumé|\bcv\b|cover letter/i.test(`${node.getAttribute("aria-label") ?? ""} ${ownText(node)}`)) return true;
    }
    return false;
  }

  /** Stable id: the element's own unique id, else (groups) its name, else af-N. Same element -> same id across scans. */
  private idFor(el: Element, kind: string, groupName?: string): string {
    const known = this.ids.get(el);
    if (known && !this.scanUsed.has(known)) { this.scanUsed.add(known); return known; }
    const root = el.getRootNode() as Document | ShadowRoot;
    const count = (id: string) => root.querySelectorAll?.(`[id="${id.replace(/["\\]/g, "\\$&")}"]`).length ?? 0;
    let id = "";
    if (el.id && count(el.id) <= 1 && !this.scanUsed.has(el.id)) id = el.id;
    else if (groupName && count(groupName) === 0 && !this.scanUsed.has(groupName)) id = groupName;
    else { do { id = `af-${++this.next}`; } while (this.scanUsed.has(id) || count(id) > 0); }
    this.scanUsed.add(id);
    this.ids.set(el, id);
    return id;
  }

  private formKeys = new WeakMap<Element, number>();
  private formKey(el: Element): number {
    let k = this.formKeys.get(el);
    if (k === undefined) { k = ++this.next; this.formKeys.set(el, k); }
    return k;
  }
  private boxKey(el: Element): number { return this.formKey(el); }

  private attrsOf(el: Element): AnalyzedField["attrs"] {
    const automationId = el.getAttribute("data-automation-id") ?? el.closest("[data-automation-id^='formField-']")?.getAttribute("data-automation-id")?.replace(/^formField-/, "") ?? "";
    return { id: el.id, name: el.getAttribute("name") ?? "", automationId, autocomplete: el.getAttribute("autocomplete") ?? "" };
  }

  private requiredOf(el: Element, label: string): boolean {
    if ((el as HTMLInputElement).required || el.getAttribute("aria-required") === "true") return true;
    if (REQUIRED_MARK.test(label)) return true;
    const labels = (el as HTMLInputElement).labels;
    return Boolean(labels && Array.from(labels).some((l) => /[*✱]/.test(l.textContent ?? "") || l.matches(".required, [class*='required' i]")));
  }

  private build(el: HTMLElement, kind: FieldKind, htmlType: HtmlType): AnalyzedField {
    const attrs = this.attrsOf(el);
    const label = labelOf(el);
    const id = this.idFor(el, kind);
    let options: string[] = [];
    if (isSelect(el)) options = Array.from(el.options).filter((o) => !isPromptOption(o) && !o.disabled).map((o) => squash(o.text)).filter(Boolean).slice(0, 300);
    else if (kind === "combobox") options = comboOptions(el);
    const maxlength = (isInput(el) || isTextarea(el)) && el.maxLength > 0 ? el.maxLength : null;
    const descriptor: FieldDescriptor = {
      field_id: id, label: stripRequired(label), name: attrs.name || attrs.automationId || "", html_type: htmlType,
      required: this.requiredOf(el, label), options, maxlength, placeholder: squash(el.getAttribute("placeholder")), section: sectionFor(el),
    };
    return { descriptor, kind, element: el, attrs };
  }

  private buildGroup(group: HTMLInputElement[], kind: "radio" | "checkbox"): AnalyzedField {
    const first = group[0];
    const single = kind === "checkbox" && group.length === 1;
    const question = single ? labelOf(first) : groupQuestion(group) || labelOf(first);
    const attrs = this.attrsOf(first);
    const id = this.idFor(first, kind, single ? undefined : first.name || undefined);
    const required = group.some((g) => g.required || g.getAttribute("aria-required") === "true") || first.closest("[role=radiogroup], fieldset")?.getAttribute("aria-required") === "true" || REQUIRED_MARK.test(question);
    const descriptor: FieldDescriptor = {
      field_id: id, label: stripRequired(question), name: attrs.name || attrs.automationId, html_type: kind,
      required, options: single ? [] : group.map(optionText), maxlength: null, placeholder: "", section: sectionFor(first),
    };
    return { descriptor, kind, element: first, group, attrs };
  }
}

/** Options of an ARIA combobox: its aria-controls listbox, or a <datalist>. */
export function comboOptions(el: HTMLElement): string[] {
  if (isInput(el) && el.list) return Array.from(el.list.options).map((o) => squash(o.value || o.text)).filter(Boolean).slice(0, 300);
  const listId = (el.getAttribute("aria-controls") || el.getAttribute("aria-owns") || "").split(/\s+/)[0];
  const list = listId ? byIdIn(el, listId) : null;
  return list ? Array.from(list.querySelectorAll("[role=option]")).filter((o) => o.getAttribute("aria-disabled") !== "true").map((o) => squash(o.getAttribute("aria-label") || o.textContent)).filter(Boolean).slice(0, 300) : [];
}

/** What a field currently holds, as text (lists joined by "; "). */
export function readValue(field: AnalyzedField): string {
  const el = field.element;
  switch (field.kind) {
    case "radio": { const c = field.group!.find((g) => g.checked); return c ? optionText(c) : ""; }
    case "checkbox": {
      const g = field.group!;
      return g.length === 1 ? (g[0].checked ? "true" : "") : g.filter((x) => x.checked).map(optionText).join("; ");
    }
    case "select": {
      const s = el as HTMLSelectElement;
      const o = s.options[s.selectedIndex];
      return o && !isPromptOption(o) ? squash(o.text) : "";
    }
    case "file": return Array.from((el as HTMLInputElement).files ?? []).map((f) => f.name).join("; ");
    case "combobox": {
      if (isInput(el)) {
        const shown = el.closest("[data-af-combobox], .select, [class*='select__control']")?.querySelector("[class*='singleValue'], [class*='single-value'], [data-af-selected]");
        return squash(el.value) || squash(shown?.textContent);
      }
      const text = squash(el.getAttribute("data-value") || el.textContent);
      return PROMPT.test(text) ? "" : text;
    }
    default: return (el as HTMLInputElement).value ?? "";
  }
}

/** Structure-only fingerprint of the current step: changes when fields are added/removed/relabelled, not when values change. */
export function formFingerprint(fields: AnalyzedField[], url = ""): string {
  let path = "";
  try { path = url ? new URL(url).origin + new URL(url).pathname : ""; } catch { path = url; }
  const rows = fields.map((f) => [f.descriptor.html_type, f.descriptor.name, f.descriptor.label, f.descriptor.required ? 1 : 0, f.descriptor.options.join(",")].join("|")).sort();
  return sha256Hex(`${path}\n${rows.join("\n")}`);
}

/** Hash of every field's current value, keyed by field_id. */
export function valuesHash(fields: AnalyzedField[]): string {
  const rows = fields.map((f) => `${f.descriptor.field_id}=${readValue(f)}`).sort();
  return sha256Hex(rows.join("\n"));
}

/** All visible fields on the page (for adapters that need a quick count). */
export const countVisibleFields = (doc: Document): number => queryAllDeep("input:not([type=hidden]), textarea, select", doc).filter(isVisible).length;
