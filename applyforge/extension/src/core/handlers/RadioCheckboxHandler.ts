// Radio groups (pick one option) and checkboxes (single yes/no box, or a group of boxes for a multi-choice question).
// Clicks the native input (fires click/input/change the way a person's click does) and verifies the checked state.
import type { MappingValue } from "../../shared/types";
import type { AnalyzedField } from "../FormAnalyzer";
import { optionText } from "../dom";
import { closestOption, truthy, type Unit } from "../options";
import { asText, type FieldHandler, type HandlerOutcome } from "./FieldHandler";

export class RadioCheckboxHandler implements FieldHandler {
  readonly name = "radio-checkbox";
  constructor(private readonly unitOf: (field: AnalyzedField) => Unit | undefined = () => undefined) {}
  canHandle(field: AnalyzedField): boolean { return field.kind === "radio" || field.kind === "checkbox"; }

  async fill(field: AnalyzedField, value: MappingValue): Promise<HandlerOutcome> {
    const group = field.group ?? [field.element as HTMLInputElement];
    if (field.kind === "radio") {
      const texts = group.map(optionText);
      const wanted = Array.isArray(value) ? value[0] ?? "" : typeof value === "boolean" ? value : asText(value);
      const byValue = group.find((r) => r.value === String(wanted));
      const pick = byValue ? { index: group.indexOf(byValue) } : closestOption(texts, wanted, this.unitOf(field));
      if (!pick) return { ok: false, reason: `no choice matches "${String(wanted)}"` };
      const radio = group[pick.index];
      if (!radio.checked) radio.click();
      return radio.checked ? { ok: true, written: texts[pick.index] } : { ok: false, reason: "the site did not keep the choice" };
    }
    if (group.length === 1) {
      const want = typeof value === "boolean" ? value : Array.isArray(value) ? value.length > 0 : truthy(asText(value));
      if (want === undefined) return { ok: false, reason: `"${asText(value)}" is not a yes/no answer` };
      const box = group[0];
      if (box.checked !== want) box.click();
      return box.checked === want ? { ok: true, written: want ? "checked" : "unchecked" } : { ok: false, reason: "the site did not keep the tick" };
    }
    const texts = group.map(optionText);
    const wanted = (Array.isArray(value) ? value : asText(value).split(/\s*[;,]\s*/)).filter(Boolean);
    const targets = new Set<number>();
    for (const w of wanted) { const p = closestOption(texts, w); if (p) targets.add(p.index); }
    if (!targets.size) return { ok: false, reason: "no option matches" };
    group.forEach((box, i) => { if (box.checked !== targets.has(i)) box.click(); });
    const ok = group.every((box, i) => box.checked === targets.has(i));
    return ok ? { ok: true, written: [...targets].map((i) => texts[i]).join("; ") } : { ok: false, reason: "the site did not keep the ticks" };
  }
}
