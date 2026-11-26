// Page engine — Discovering the fillable questions on the page (and scrolling it so lazy sections render first).
import type { QuestionClass } from "../features/bot/contracts";
import { formatOf } from "./dates";
import { state, BUTTONISH, tag, isSelect, isTextarea, isInput, isControl, squash, excluded, pause, type FieldKind, type Descriptor, type Control, type Field } from "./core";
import { roots, scannedByParent, isVisible, ownText, byIdIn, contextFor, labelFor, groupQuestion, optionText, ariaChecked, ariaOptionText, fieldId, comboboxOptions, shownValue, verdictFor, verdictProps, boxVisible } from "./dom";
import { clearHighlights } from "./overlay";
import { currentValue, isSubmitLike, dateGroups, dateValue, promptContainer, selectedTexts } from "./write";

// ----- discovery -----

/** The role=radio options of an ARIA radio group (none when it holds native radios). */
export function ariaRadios(holder: HTMLElement): HTMLElement[] {
  if (holder.querySelector("input[type=radio]")) return [];
  return Array.from(holder.querySelectorAll<HTMLElement>("[role=radio]")).filter((o) => isVisible(o) && o.getAttribute("aria-disabled") !== "true" && !(o as HTMLButtonElement).disabled);
}
/** A label element (aria-labelledby) marked required by class (".req", "required"). */
export function labelledByRequired(el: Element): boolean {
  return (el.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter(Boolean).some((id) => { const n = byIdIn(el, id); return Boolean(n && (n.matches(".req, [class*='required' i]") || /\*\s*$/.test(n.textContent ?? ""))); });
}

export function scan(guarded = true): Descriptor[] {
  clearHighlights();
  state.fields.clear();
  state.descriptors?.clear();
  if (scannedByParent()) return [];
  return discover(roots(), guarded);
}

/**
 * Lists the fillable questions in these scopes and registers them in state.fields. Secrets are never listed.
 * Without `guarded`, sensitive / demographic / consent questions and every checkbox are left out (v0.10 behaviour).
 * With `guarded` (Autopilot), they are listed with their `qclass` so the run can decide what it may answer.
 */
export function discover(scopes: ParentNode[], guarded: boolean): Descriptor[] {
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
  remember(out);
  return out;
}

/** Keeps each descriptor and the value a field showed the first time it was seen (a user's own answer differs). */
function remember(found: Descriptor[]) {
  const descriptors = (state.descriptors ??= new Map());
  const initials = (state.initials ??= new Map());
  for (const d of found) {
    descriptors.set(d.id, d);
    if (initials.has(d.id)) continue;
    const field = state.fields.get(d.id);
    if (field) { try { initials.set(d.id, currentValue(field)); } catch { /* unreadable now: no baseline */ } }
  }
}

// ---------- page traversal ----------

export function scrollAreas(): Array<Element | Window> {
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
export async function revealWholePage() {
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
