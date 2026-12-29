// Native <select>: picks the closest option (exact, yes/no, numeric ranges, containment) and fires input + change.
import type { MappingValue } from "../../shared/types";
import { isPromptOption, type AnalyzedField } from "../FormAnalyzer";
import { squash, viewOf } from "../dom";
import { closestOption, type Unit } from "../options";
import { asText, type FieldHandler, type HandlerOutcome } from "./FieldHandler";

export class DropdownHandler implements FieldHandler {
  readonly name = "dropdown";
  constructor(private readonly unitOf: (field: AnalyzedField) => Unit | undefined = () => undefined) {}
  canHandle(field: AnalyzedField): boolean { return field.kind === "select"; }

  async fill(field: AnalyzedField, value: MappingValue): Promise<HandlerOutcome> {
    const select = field.element as HTMLSelectElement;
    const all = Array.from(select.options);
    const usable = all.filter((o) => !o.disabled && !isPromptOption(o));
    const wanted = Array.isArray(value) ? value[0] ?? "" : typeof value === "boolean" ? value : asText(value);
    const byValue = usable.find((o) => o.value === String(wanted));
    const pick = byValue ? { text: squash(byValue.text) } : closestOption(usable.map((o) => squash(o.text)), wanted, this.unitOf(field));
    if (!pick) return { ok: false, reason: `no option matches "${String(wanted)}"` };
    const option = byValue ?? usable.find((o) => squash(o.text) === pick.text)!;
    const view = viewOf(select);
    const setter = Object.getOwnPropertyDescriptor(view.HTMLSelectElement.prototype, "value")?.set;
    select.focus({ preventScroll: true });
    if (setter) setter.call(select, option.value); else select.value = option.value;
    if (select.selectedIndex !== all.indexOf(option)) select.selectedIndex = all.indexOf(option);
    select.dispatchEvent(new view.Event("input", { bubbles: true, composed: true }));
    select.dispatchEvent(new view.Event("change", { bubbles: true, composed: true }));
    select.blur();
    return select.options[select.selectedIndex] === option ? { ok: true, written: squash(option.text) } : { ok: false, reason: "the site did not keep the choice" };
  }
}
