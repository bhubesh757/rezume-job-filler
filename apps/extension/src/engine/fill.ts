// Page engine — The fill run (verify every write), undo, user edits and captured answers.
import type { UserEdit } from "../features/autofill/contracts";
import type { BadgeSource, FillProgressEvent, QuestionState, UserValue } from "../features/journey/contracts";
import { inferChoiceKey } from "../features/autofill/option-pick";
import { pickDeclineOption } from "./questions";
import { chromeApi, state, isSelect, isInput, isControl, squash, excluded, pause, normalize, CHOICE_KEYS, type Field, type OriginalValue } from "./core";
import { scannedByParent, isVisible, labelFor, optionText, ariaChecked, ariaOptionText, radioFirst, radioQuestion, radioTexts, radioRequired, comboboxOptions, boxVisible } from "./dom";
import { undoAttachments, undoCount } from "./files";
import { cleanSource, progressState } from "./marks";
import { userValues as computeUserValues, type UserValueInput } from "./uservalues";
import { reduceMotion, moveGuideTo, markGuide, removeGuide } from "./overlay";
import { setNativeValue, press, isSubmitLike, pointerClick, fieldName, visibleListboxes, enabledOption, menuOpen, liveElement, waitForOptions, chooseFromMenu, currentValue, writeField, restoreDate, promptLabelOf, waitPromptOptions, clearPrompt, boxesOf, restoreBoxes } from "./write";

// ---------- fill / undo / capture ----------

/** RJF_FILL_FIELDS item. `source` / `confidence` (optional, v0.12) only shape the RJF_FILL_PROGRESS events. */
export type FillItem = { fieldId: string; value: string; key?: string; decline?: boolean; eeoDecline?: boolean; source?: BadgeSource; confidence?: number };

/** Required by markup (radio groups: any radio), used for "required" progress and for parking the view. */
export function fieldRequired(f: Field): boolean {
  return f.kind === "radio" ? radioRequired(f) : (isControl(f.element) && f.element.required) || f.element.getAttribute("aria-required") === "true";
}

/** One RJF_FILL_PROGRESS broadcast (#6). Best effort: nobody listening is fine. */
function progress(fieldId: string, field: Field | undefined, qstate: QuestionState, source: BadgeSource | undefined, started: number) {
  let question = "";
  try { question = field ? questionOf(field) : ""; } catch { /* detached */ }
  const event: FillProgressEvent = { type: "RJF_FILL_PROGRESS", fieldId, question, state: qstate, ...(source ? { source } : {}), elapsedMs: Math.max(0, Date.now() - started) };
  try { void Promise.resolve(chromeApi?.runtime?.sendMessage?.(event as unknown as Record<string, unknown>)).catch(() => undefined); } catch { /* extension reloaded */ }
}

/** The element that stands for a field on screen (first radio / box of a group, or the control). */
export const anchorElement = (field: Field): HTMLElement => (field.kind === "radio" ? radioFirst(field) : field.element) as HTMLElement;
export function fieldShown(field: Field): boolean {
  if (field.kind === "radio") return isVisible(radioFirst(field));
  if (field.kind === "checkbox") return boxVisible(field.element as HTMLInputElement);
  return isVisible(field.element);
}

/** Puts a field back to a value read with currentValue() before a write (best effort). */
export async function restoreValue(fieldId: string, field: Field, original: OriginalValue) {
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
export async function choicesOf(fieldId: string, field: Field): Promise<string[]> {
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

export async function fill(items: FillItem[], final = true) {
  const results: Array<{ fieldId: string; ok: boolean; reason?: string; value?: string }> = [];
  const started = Date.now();
  for (const item of items) {
    const field = state.fields.get(item.fieldId);
    const source = cleanSource(item.source);
    const settle = (ok: boolean) => progress(item.fieldId, field, progressState({ source, confidence: item.confidence }, ok, Boolean(field && fieldRequired(field))), source, started);
    if (field && field.kind !== "radio" && !field.element.isConnected) { try { liveElement(item.fieldId, field.element as HTMLElement, ""); } catch { /* reported below */ } }
    if (!field || !anchorElement(field).isConnected || !fieldShown(field)) {
      results.push({ fieldId: item.fieldId, ok: false, reason: "Field is no longer available on the page." });
      settle(false);
      continue;
    }
    const decline = item.decline === true || item.eeoDecline === true;
    if (!decline && !String(item.value ?? "").trim()) { results.push({ fieldId: item.fieldId, ok: false, reason: "The reviewed value is empty." }); settle(false); continue; }
    progress(item.fieldId, field, "filling", source, started);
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
      settle(true);
    } catch (error) {
      try {
        if (normalize(original) !== normalize(currentValue(field)) && !(field.kind === "combobox" && !field.prompt && !original)) await restoreValue(item.fieldId, field, before);
      } catch { /* leave as is */ }
      results.push({ fieldId: item.fieldId, ok: false, reason: error instanceof Error ? error.message : "Could not verify the value." });
      markGuide(false);
      settle(false);
    }
    await pause(reduceMotion() ? 0 : 120);
  }
  if (!final) return { results, undoAvailable: undoCount() };
  return { results, ...finishFill(results) };
}

/** Ends a fill run: parks the view on the first required field still empty (or the first filled one). */
export function finishFill(results: Array<{ fieldId: string; ok: boolean }> = []) {
  removeGuide();
  const scanned = [...state.fields.entries()];
  const next = scanned.find(([, f]) => fieldRequired(f) && !currentValue(f).trim());
  const firstOk = results.find((r) => r.ok);
  const target = next?.[1] ?? (firstOk ? state.fields.get(firstOk.fieldId) : undefined);
  (target?.kind === "radio" ? radioFirst(target) : target?.element)?.scrollIntoView({ block: "center", behavior: reduceMotion() ? "auto" : "smooth" });
  const nextLabel = next ? (next[1].kind === "radio" ? radioQuestion(next[1]) : labelFor(next[1].element).question) : undefined;
  return { undoAvailable: undoCount(), nextRequiredLabel: nextLabel?.slice(0, 80) };
}

/** Puts a native select back on the option it had (by index when it still shows that text). */
export function restoreSelect(select: HTMLSelectElement, text: string, index?: number) {
  const options = Array.from(select.options);
  const target = index !== undefined && index >= 0 && squash(options[index]?.text) === text ? index
    : Math.max(0, options.findIndex((o) => squash(o.text) === text));
  if (select.selectedIndex === target) return;
  select.selectedIndex = target;
  select.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
  select.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
}

export async function undo() {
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
export function questionOf(field: Field): string {
  return (field.kind === "radio" ? radioQuestion(field) : labelFor(field.element).question).replace(/\s*\*\s*$/, "").slice(0, 200);
}

/** Fields we filled whose value the user has since changed or cleared (compared with what we filled). */
export function userEdits(): UserEdit[] {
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

/** Answers the user typed on this page (non-sensitive, scanned fields only), for "Remember answers". */
export function capture() {
  return [...state.fields.entries()]
    .map(([id, field]) => {
      const question = field.kind === "radio" ? radioQuestion(field) : labelFor(field.element).question;
      return { fieldId: id, question: question.slice(0, 200), kind: field.kind, value: currentValue(field).slice(0, 2000) };
    })
    .filter((item) => item.question && item.value.trim() && !excluded(item.question));
}

/** Values the user typed or chose themselves (RJF_USER_VALUES, #9): sensitive questions are never reported. */
export function userValues(): UserValue[] {
  if (scannedByParent()) return [];
  const inputs: UserValueInput[] = [];
  for (const [id, field] of state.fields) {
    if (!anchorElement(field).isConnected) continue;
    const d = state.descriptors?.get(id);
    let current = "";
    try { current = currentValue(field); } catch { continue; }
    const filled = state.originals.get(id)?.filledValue;
    inputs.push({
      fieldId: id, question: d?.question || questionOf(field), label: d?.label, kind: field.kind, inputType: d?.inputType,
      autocomplete: d?.autocomplete, name: d?.name, qclass: d?.qclass, multi: Boolean(field.group && field.group.length > 1),
      initial: state.initials?.get(id), ...(filled !== undefined ? { filled } : {}), current,
    });
  }
  return computeUserValues(inputs);
}
