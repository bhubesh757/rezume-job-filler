// Text, email, tel, url, number, date and textarea controls, including React/Vue controlled inputs:
// writes through the native prototype setter, then fires input + change + blur so the framework state updates.
import type { MappingValue } from "../../shared/types";
import type { AnalyzedField } from "../FormAnalyzer";
import { normalize, setNativeValue } from "../dom";
import { asText, type FieldHandler, type HandlerOutcome } from "./FieldHandler";

export function toIsoDate(value: string): string | undefined {
  const v = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  const dmy = v.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, "0")}-${dmy[1].padStart(2, "0")}`;
  const t = Date.parse(v);
  return Number.isNaN(t) ? undefined : new Date(t).toISOString().slice(0, 10);
}

export class ReactInputHandler implements FieldHandler {
  readonly name = "react-input";
  canHandle(field: AnalyzedField): boolean { return field.kind === "text" || field.kind === "textarea"; }

  async fill(field: AnalyzedField, value: MappingValue): Promise<HandlerOutcome> {
    const el = field.element as HTMLInputElement | HTMLTextAreaElement;
    let text = asText(value);
    if (el.getAttribute("type") === "date") {
      const iso = toIsoDate(text);
      if (!iso) return { ok: false, reason: `"${text}" is not a date` };
      text = iso;
    }
    const whole = wholeNumberFor(el, text);
    if (whole !== undefined) text = whole;
    if (el.maxLength > 0 && text.length > el.maxLength) text = text.slice(0, el.maxLength);
    if (el.readOnly) return { ok: false, reason: "field is read-only" };
    setNativeValue(el, text);
    if (normalize(el.value) !== normalize(text)) {
      if (chipsShow(el, text)) return { ok: true, written: text };
      return { ok: false, reason: "the site did not keep the value" };
    }
    return { ok: true, written: text };
  }
}

/**
 * A decimal ("3.5") going into a control that takes whole numbers only, rounded down ("3"); undefined when the value is
 * not a decimal or the control accepts fractions. Whole-number hints: type=number without a fractional step (the default
 * step is 1), inputmode=numeric (decimal keyboards use inputmode=decimal), data-numeric="whole"/"integer", and a pattern
 * the decimal fails but its whole part passes.
 */
export function wholeNumberFor(el: HTMLInputElement | HTMLTextAreaElement, text: string): string | undefined {
  const m = text.trim().match(/^(-?\d+)[.,]\d+$/);
  if (!m || el.tagName !== "INPUT") return undefined;
  const input = el as HTMLInputElement;
  const floor = String(Math.floor(Number(text.trim().replace(",", "."))));
  const type = (input.getAttribute("type") ?? "text").toLowerCase();
  if (type === "number") {
    const step = (input.getAttribute("step") ?? "").trim().toLowerCase();
    return step === "any" || (step !== "" && !Number.isInteger(Number(step))) ? undefined : floor;
  }
  if (/^(whole|integer|int|digits)$/i.test(input.dataset.numeric ?? "")) return floor;
  if ((input.getAttribute("inputmode") ?? "").toLowerCase() === "numeric") return floor;
  const pattern = input.getAttribute("pattern");
  if (pattern) {
    try {
      const re = new RegExp(`^(?:${pattern})$`, "u");
      if (!re.test(text.trim()) && re.test(floor)) return floor;
    } catch { /* invalid pattern: ignore */ }
  }
  return undefined;
}

const CHIP = ".chip, [class*='chip'], [class*='tag'], [class*='token'], [data-skill], [role=listitem]";
const CHIP_BOX = /(^|[-_\s])(chips?|tags?|tokens?|pills?)([-_\s]|$)/i;

/** Texts of the chips next to a chip input (nearest wrapper, up to 3 levels up, that holds any). */
export function chipTexts(el: HTMLElement): string[] {
  let node: HTMLElement | null = el.parentElement;
  for (let depth = 0; node && depth < 3 && !node.matches("form, body"); depth += 1, node = node.parentElement) {
    const chips = Array.from(node.querySelectorAll<HTMLElement>(CHIP)).filter((c) => c !== el && !c.contains(el)).map((c) => normalize(c.dataset.skill || c.textContent || ""));
    if (chips.length) return chips;
  }
  return [];
}

/** Tag / chip inputs turn typed text into chips and clear the box: accept when every part now shows next to it. */
export function chipsShow(el: HTMLElement, text: string): boolean {
  const parts = text.split(/\s*,\s*/).map(normalize).filter(Boolean);
  if (!parts.length) return false;
  const chips = chipTexts(el);
  return chips.length > 0 && parts.every((p) => chips.some((c) => c === p || c.startsWith(`${p} `) || c.startsWith(p)));
}

/** A tag / chip input: a text box inside a chips/tags/tokens wrapper, next to chips, or one that says "press Enter". */
export function isChipInput(el: HTMLElement): boolean {
  if (el.tagName !== "INPUT" || !/^(text|search|)$/i.test(el.getAttribute("type") ?? "")) return false;
  if (/press (enter|return)|hit enter|(add|type) (a |more )?(skills?|tags?|keywords?) (and|then) press/i.test(el.getAttribute("placeholder") ?? "")) return true;
  let node: HTMLElement | null = el.parentElement;
  for (let depth = 0; node && depth < 2 && !node.matches("form, body"); depth += 1, node = node.parentElement) {
    if (CHIP_BOX.test(String(node.getAttribute("class") ?? "")) || CHIP_BOX.test(node.id)) return true;
  }
  return chipTexts(el).length > 0 && Boolean(el.parentElement?.querySelector(".chip, [data-skill]"));
}
