// Page engine — Writing values the way a person would: native setters, typing, keys, selects, custom menus, segmented dates,
// Workday prompts and tick boxes. Every writer returns what it expects to see so the fill can verify it.
import { norm as normChoice, pickOption, searchTerms } from "../features/autofill/option-pick";
import type { ChoiceKey } from "../features/autofill/option-pick";
import { parseDateValue, renderDate, segmentPart, segmentText } from "./dates";
import { state, tag, isSelect, isInput, isControl, squash, pause, normalize, type FieldEl, type Segment, type Field, type Realm } from "./core";
import { viewOf, isVisible, ownText, byIdIn, labelFor, optionText, ariaChecked, ariaOptionText, radioChecked, optionLabel, containerOf, shownValue } from "./dom";

// ---------- writing values ----------


/** Sets a value the way a person typing would, so framework-controlled inputs keep it. */
export function setNativeValue(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const view = viewOf(element) as Realm;
  const proto = element instanceof view.HTMLTextAreaElement ? view.HTMLTextAreaElement.prototype : view.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  element.focus({ preventScroll: true });
  if (setter) setter.call(element, value); else element.value = value;
  element.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
  element.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
  element.dispatchEvent(new Event("blur", { bubbles: false }));
  element.blur();
}

/** Types into a searchable dropdown WITHOUT blurring it (blur closes react-select style menus and clears the search). */
export function typeInto(input: HTMLInputElement, text: string) {
  const view = viewOf(input) as Realm;
  if (input.ownerDocument.activeElement !== input) input.focus({ preventScroll: true });
  const setter = Object.getOwnPropertyDescriptor(view.HTMLInputElement.prototype, "value")?.set;
  if (setter) setter.call(input, text); else input.value = text;
  input.dispatchEvent(new view.InputEvent("input", { bubbles: true, composed: true, inputType: "insertText", data: text }));
}

export const KEY_CODES = { ArrowDown: 40, ArrowUp: 38, Enter: 13, Escape: 27 } as const;
export function press(el: Element, key: keyof typeof KEY_CODES) {
  const view = viewOf(el) as Realm;
  const init = { key, code: key, keyCode: KEY_CODES[key], which: KEY_CODES[key], bubbles: true, cancelable: true, composed: true };
  el.dispatchEvent(new view.KeyboardEvent("keydown", init));
  el.dispatchEvent(new view.KeyboardEvent("keyup", init));
}

/** Submit buttons, image inputs and real links are never clicked. */
export function isSubmitLike(el: Element): boolean {
  const control = el.closest("button, input[type=submit], input[type=image], a[href]");
  if (!control) return false;
  if (tag(control) === "A") return !/^\s*(#|javascript:)/i.test(control.getAttribute("href") ?? "");
  if (tag(control) === "INPUT") return true;
  const button = control as HTMLButtonElement;
  return button.type === "submit" && button.form !== null;
}

/** A mouse click as a person makes it (pointer + mouse events), for widgets that listen to any of them. */
export function pointerClick(target: HTMLElement) {
  if (isSubmitLike(target)) throw new Error("Refused to click a submit button or link.");
  const view = viewOf(target) as Realm;
  const r = target.getBoundingClientRect();
  const base = { bubbles: true, cancelable: true, composed: true, view, button: 0, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
  const Pointer = view.PointerEvent ?? view.MouseEvent;
  target.dispatchEvent(new Pointer("pointerdown", { ...base, buttons: 1, pointerType: "mouse", isPrimary: true }));
  target.dispatchEvent(new view.MouseEvent("mousedown", { ...base, buttons: 1 }));
  target.dispatchEvent(new Pointer("pointerup", { ...base, pointerType: "mouse", isPrimary: true }));
  target.dispatchEvent(new view.MouseEvent("mouseup", base));
  target.dispatchEvent(new view.MouseEvent("click", base));
}

/** Short field name for messages ("Country"). */
export function fieldName(el: Element): string {
  return (labelFor(el as FieldEl).question.replace(/\s*\*\s*$/, "") || "this dropdown").slice(0, 60);
}

export function selectOption(select: HTMLSelectElement, value: string, key?: ChoiceKey): { index: number; text: string } {
  const all = Array.from(select.options);
  const usable = all.map((_, i) => i).filter((i) => !all[i].disabled && !(all[i].parentElement as HTMLOptGroupElement | null)?.disabled);
  const raw = value.trim();
  // Duplicate labels: prefer the one whose value matches exactly, else the first enabled one.
  const first = (hits: number[]) => hits.find((i) => all[i].value === raw) ?? hits[0];
  let index = first(usable.filter((i) => squash(all[i].text) === raw || all[i].value === raw));
  if (index === undefined) {
    const n = normChoice(raw);
    index = first(usable.filter((i) => normChoice(all[i].text) === n || normChoice(all[i].value) === n));
  }
  if (index === undefined) {
    const real = usable.filter((i) => all[i].value !== "");
    const pick = pickOption(real.map((i) => squash(all[i].text)), raw, key);
    if (pick && "ambiguous" in pick) throw new Error(`Several choices match “${raw}” (${pick.ambiguous.join(", ")}) — choose the right one yourself.`);
    if (pick) index = real[pick.index];
  }
  if (index === undefined) throw new Error(`None of the choices match “${raw}” — choose it yourself.`);
  if (select.selectedIndex !== index) {
    select.selectedIndex = index;
    select.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    select.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
  }
  return { index, text: squash(all[index].text) };
}

// ----- custom dropdowns (ARIA combobox, react-select, listbox buttons with portal menus) -----

export function menuRoots(el: Element): Array<Document | ShadowRoot> {
  const own = el.getRootNode() as Document | ShadowRoot;
  return own === el.ownerDocument ? [own] : [own, el.ownerDocument];
}
export function visibleListboxes(el: Element): HTMLElement[] {
  return menuRoots(el).flatMap((root) => Array.from(root.querySelectorAll<HTMLElement>("[role=listbox]"))).filter(isVisible);
}
export const optionsIn = (scope: ParentNode) => Array.from(scope.querySelectorAll<HTMLElement>("[role=option]")).filter(isVisible);
export const enabledOption = (o: HTMLElement) => o.getAttribute("aria-disabled") !== "true" && !o.hasAttribute("disabled") && !o.closest("[role=group][aria-disabled='true']");

/** The menu that belongs to this control: aria-controls/aria-owns, else the one listbox that appeared after
 *  opening (portals), else a listbox inside the control's wrapper. Never an unrelated menu already open. */
export function findMenu(el: HTMLElement, before: Set<Element>): HTMLElement | "ambiguous" | undefined {
  for (const attr of ["aria-controls", "aria-owns"]) {
    for (const id of (el.getAttribute(attr) ?? "").split(/\s+/).filter(Boolean)) {
      const node = (byIdIn(el, id) ?? el.ownerDocument.getElementById(id)) as HTMLElement | null;
      if (node && isVisible(node) && (node.matches("[role=listbox]") || node.querySelector("[role=option]"))) return node;
    }
  }
  const box = containerOf(el);
  const fresh = visibleListboxes(el).filter((lb) => !before.has(lb));
  if (fresh.length === 1) return fresh[0];
  if (fresh.length > 1) { const near = fresh.filter((lb) => box.contains(lb)); return near.length === 1 ? near[0] : "ambiguous"; }
  const inline = Array.from(box.querySelectorAll<HTMLElement>("[role=listbox]")).filter((lb) => isVisible(lb) && !before.has(lb));
  return inline.length === 1 ? inline[0] : undefined;
}

export function menuOpen(el: HTMLElement, before: Set<Element>): boolean {
  if (el.getAttribute("aria-expanded") === "true") return true;
  const menu = findMenu(el, before);
  return menu === "ambiguous" || Boolean(menu && optionsIn(menu).length);
}

export function showsChoice(el: FieldEl, chosen: string): boolean {
  const want = normChoice(chosen);
  const shown = normChoice(shownValue(el));
  if (shown && (shown === want || (want.length >= 3 && shown.includes(want)))) return true;
  return Array.from(containerOf(el).querySelectorAll<HTMLInputElement>("input[type=hidden]")).some((h) => h.value && normChoice(h.value) === want);
}

/** The live element for a field: re-found by id when the site re-rendered it. Throws an actionable error when gone. */
export function liveElement(fieldId: string, el: HTMLElement, what: string): HTMLElement {
  if (el.isConnected) return el;
  const again = el.id ? el.ownerDocument.getElementById(el.id) : null;
  if (again && again.tagName === el.tagName) {
    state.ids.set(again, fieldId);
    const field = state.fields.get(fieldId);
    if (field) field.element = again;
    return again;
  }
  throw new Error(`The ${what} dropdown was replaced on the page while it was being filled — choose it yourself.`);
}

/** Waits (up to `ms`) for this control's menu to show a stable list of options. */
export async function waitForOptions(current: () => HTMLElement, before: Set<Element>, stale: Set<Element>, ms: number, nudge?: () => void) {
  const start = Date.now();
  let signature = "";
  let since = 0;
  let nudged = false;
  let last: HTMLElement[] = [];
  while (Date.now() - start < ms) {
    const el = current();
    const menu = findMenu(el, before);
    if (menu === "ambiguous") return { options: [] as HTMLElement[], ambiguousMenu: true };
    const options = menu ? optionsIn(menu) : [];
    // Right after re-typing, the previous list may still be on screen; give the site time to replace it.
    const outdated = options.length > 0 && options.every((o) => stale.has(o)) && Date.now() - start < 700;
    if (options.length && !outdated) {
      const sig = options.map((o) => o.textContent).join("\u0001");
      if (sig !== signature) { signature = sig; since = Date.now(); last = options; }
      else if (Date.now() - since >= 150) return { options, ambiguousMenu: false };
    } else if (!options.length && nudge && !nudged && Date.now() - start > 450) { nudged = true; nudge(); }
    await pause(50);
  }
  return { options: last.filter((o) => o.isConnected), ambiguousMenu: false };
}

/** Options with one label that are the same choice: each in its own group, or all with one stored value. */
export function sameChoice(options: HTMLElement[]): boolean {
  const groups = options.map((o) => o.closest("[role=group], optgroup"));
  if (groups.every(Boolean) && new Set(groups).size === options.length) return true;
  const values = options.map((o) => o.getAttribute("data-value") ?? o.getAttribute("value") ?? o.getAttribute("data-id") ?? "");
  return values.every((v) => v && v === values[0]);
}

export type Picked = { index: number; text: string } | { ambiguous: string[] } | undefined;

/** pickOption over full option texts and, when an option has a separate label line, over those labels. Exact wins. */
export function pickFromTexts(full: string[], primary: string[], value: string, key?: ChoiceKey): Picked {
  const want = normChoice(value);
  const a = pickOption(full, value, key);
  if (a && "index" in a && normChoice(full[a.index]) === want) return { index: a.index, text: full[a.index] };
  const differs = primary.some((p, i) => p !== full[i]);
  const b = differs ? pickOption(primary, value, key) : undefined;
  if (b && "index" in b && (normChoice(primary[b.index]) === want || !(a && "index" in a))) return { index: b.index, text: primary[b.index] };
  if (a && "index" in a) return { index: a.index, text: full[a.index] };
  return a ?? (b && "ambiguous" in b ? b : undefined);
}
export const pickLabeled = (options: HTMLElement[], value: string, key?: ChoiceKey) =>
  pickFromTexts(options.map((o) => squash(o.textContent)), options.map(optionLabel), value, key);

export function canScroll(el: Element): boolean {
  if (el.scrollHeight <= el.clientHeight + 4) return false;
  const overflow = viewOf(el).getComputedStyle(el).overflowY;
  return overflow === "auto" || overflow === "scroll" || overflow === "overlay";
}

/** The element that scrolls this menu: the listbox itself, a close ancestor, or a wrapper inside it. */
export function scrollerOf(menu: HTMLElement): HTMLElement | undefined {
  if (canScroll(menu)) return menu;
  let node = menu.parentElement;
  for (let depth = 0; node && depth < 3 && !node.matches("body, html, form"); depth += 1, node = node.parentElement) if (canScroll(node)) return node;
  return Array.from(menu.querySelectorAll<HTMLElement>(":scope > *, :scope > * > *")).find(canScroll);
}

/** True when the list holds more rows than are in the DOM (react-window style): it is taller than its options. */
export function isVirtualized(scroller: HTMLElement, options: HTMLElement[]): boolean {
  if (options.some((o) => Number(o.getAttribute("aria-setsize")) > options.length)) return true;
  const rendered = options.reduce((h, o) => h + o.getBoundingClientRect().height, 0);
  const row = options.length ? rendered / options.length : 30;
  return scroller.scrollHeight > rendered + row * 2 + 20;
}

export function setScroll(el: HTMLElement, top: number) {
  el.scrollTop = top;
  el.dispatchEvent(new (viewOf(el) as Realm).Event("scroll"));
}

export type ListEntry = { full: string; primary: string; enabled: boolean; top: number };

/** Scrolls one list from the top (≤ 40 steps), recording every option it renders; stops early on an exact match. */
export async function collectVirtual(menu: () => HTMLElement | undefined, scroller: HTMLElement, value: string): Promise<ListEntry[]> {
  const want = normChoice(value);
  const seen = new Map<string, ListEntry>();
  const read = () => {
    const m = menu();
    for (const o of m ? optionsIn(m) : []) {
      const full = squash(o.textContent);
      if (full && !seen.has(full)) seen.set(full, { full, primary: optionLabel(o), enabled: enabledOption(o), top: scroller.scrollTop });
    }
  };
  setScroll(scroller, 0);
  await pause(100);
  read();
  for (let step = 0; step < 40 && scroller.isConnected; step += 1) {
    if ([...seen.values()].some((e) => e.enabled && (normChoice(e.full) === want || normChoice(e.primary) === want))) break;
    const before = scroller.scrollTop;
    setScroll(scroller, before + Math.max(24, scroller.clientHeight * 0.8));
    await pause(100);
    read();
    if (scroller.scrollTop <= before) break; // reached the end
  }
  return [...seen.values()];
}

/** Brings a recorded row back into the DOM and returns its live option element. */
export async function scrollToEntry(menu: () => HTMLElement | undefined, scroller: HTMLElement, entry: ListEntry): Promise<HTMLElement | undefined> {
  setScroll(scroller, entry.top);
  for (let i = 0; i < 10; i += 1) {
    await pause(60);
    const m = menu();
    const hit = (m ? optionsIn(m) : []).find((o) => squash(o.textContent) === entry.full && enabledOption(o));
    if (hit) return hit;
  }
  return undefined;
}

/** Waits up to 1.5 s for the control to show `chosen` (ideally with its menu closed). */
export async function confirmChoice(current: () => HTMLElement, chosen: string, before: Set<Element>): Promise<boolean> {
  const deadline = Date.now() + 1500;
  while (Date.now() < deadline) {
    await pause(60);
    if (showsChoice(current(), chosen) && !menuOpen(current(), before)) return true;
  }
  return showsChoice(current(), chosen); // shown, though the menu stayed open
}

/**
 * Keyboard fallback for lists that ignore pointer clicks: ArrowDown/ArrowUp following aria-activedescendant
 * until the active option is exactly `chosen`, then Enter. Gives up (false) when the list has no active option.
 */
export async function chooseByKeyboard(el: HTMLElement, chosen: string, before: Set<Element>): Promise<boolean> {
  const want = normChoice(chosen);
  const active = () => {
    const id = el.getAttribute("aria-activedescendant");
    const node = id ? (byIdIn(el, id) ?? el.ownerDocument.getElementById(id)) as HTMLElement | null : null;
    return node?.isConnected ? node : undefined;
  };
  const isWanted = (node?: HTMLElement) => Boolean(node && enabledOption(node) && (normChoice(squash(node.textContent)) === want || normChoice(optionLabel(node)) === want));
  el.focus({ preventScroll: true });
  if (!menuOpen(el, before)) { press(el, "ArrowDown"); await pause(150); }
  for (const key of ["ArrowDown", "ArrowUp"] as const) {
    let last: HTMLElement | undefined;
    let still = 0;
    for (let i = 0; i < 400; i += 1) {
      const node = active();
      if (isWanted(node)) { press(el, "Enter"); return confirmChoice(() => el, chosen, before); }
      if (!node && i >= 2) return false; // this list has no keyboard highlight we can follow
      if (node === last) { if (++still >= 2) break; } else { still = 0; last = node; }
      press(el, key);
      await pause(30);
    }
  }
  return false;
}

/**
 * Opens a custom dropdown (only during a fill the user started), finds the option for `value` in this
 * control's own menu and clicks it, then checks the page shows it. Returns the chosen option text.
 */
export async function chooseFromMenu(fieldId: string, start: HTMLElement, value: string, key?: ChoiceKey): Promise<string> {
  let el = start;
  const what = fieldName(start);
  const current = () => (el = liveElement(fieldId, el, what));
  const searchable = isInput(start) && !start.readOnly;
  const before = new Set<Element>(visibleListboxes(start));
  const typedBefore = searchable ? (start as HTMLInputElement).value : "";
  let typed = false;
  let sawOptions = false;
  let ambiguous: string[] | undefined;
  let unavailable: string | undefined;
  try {
    let stale = new Set<Element>();
    for (const term of searchable ? searchTerms(value, key) : [value]) {
      if (searchable) { typeInto(current() as HTMLInputElement, term); typed = true; }
      else if (current().getAttribute("aria-expanded") !== "true") { el.scrollIntoView({ block: "center" }); pointerClick(el); }
      const found = await waitForOptions(current, before, stale, 2000, () => { if (current().getAttribute("aria-expanded") !== "true") press(el, "ArrowDown"); });
      if (found.ambiguousMenu) throw new Error(`More than one list opened for ${what} — choose “${value}” yourself.`);
      if (found.options.length) sawOptions = true;
      stale = new Set(found.options);
      const usable = found.options.filter(enabledOption);
      let pick = pickLabeled(usable, value, key);
      let option: HTMLElement | undefined;
      // A virtualised list only renders the rows in view: scroll this list (bounded) to see the rest before
      // settling for anything but an exact match.
      const menu = findMenu(current(), before);
      const scroller = menu && menu !== "ambiguous" ? scrollerOf(menu) : undefined;
      if (scroller && !(pick && "index" in pick && normChoice(pick.text) === normChoice(value)) && isVirtualized(scroller, found.options)) {
        const deep = await collectVirtual(() => { const m = findMenu(current(), before); return m && m !== "ambiguous" ? m : undefined; }, scroller, value);
        const enabled = deep.filter((e) => e.enabled);
        const deepPick = pickFromTexts(enabled.map((e) => e.full), enabled.map((e) => e.primary), value, key);
        if (deepPick && "index" in deepPick) {
          const entry = enabled[deepPick.index];
          option = await scrollToEntry(() => { const m = findMenu(current(), before); return m && m !== "ambiguous" ? m : undefined; }, scroller, entry);
          if (!option) throw new Error(`The ${what} list moved before “${deepPick.text}” could be chosen — choose it yourself.`);
          pick = { index: -1, text: deepPick.text };
        } else {
          pick = deepPick;
          if (!pick) {
            const off = pickFromTexts(deep.map((e) => e.full), deep.map((e) => e.primary), value, key);
            if (off && "index" in off && !deep[off.index].enabled) unavailable = off.text;
          }
        }
      }
      if (pick && "ambiguous" in pick) { ambiguous = pick.ambiguous; break; }
      if (!pick) {
        if (!unavailable) {
          const off = pickLabeled(found.options, value, key);
          if (off && "index" in off && !enabledOption(found.options[off.index])) unavailable = off.text;
        }
        continue;
      }
      const chosen = pick.text;
      option ??= usable[pick.index];
      // The same label on different choices (two "Portland" offices) is a guess: refuse. The same choice listed
      // twice (a "Suggested" group plus the full list, or an identical stored value) is fine.
      const twins = usable.filter((o) => o !== option && squash(o.textContent) === squash(option!.textContent));
      if (twins.length && !sameChoice([option, ...twins])) {
        throw new Error(`“${chosen}” is ambiguous: ${twins.length + 1} ${what} choices have that label — choose the right one yourself.`);
      }
      if (!option.isConnected) { // re-rendered between reading and clicking
        const live = findMenu(current(), before);
        option = (live && live !== "ambiguous" ? optionsIn(live).filter(enabledOption) : []).find((o) => squash(o.textContent) === squash(option!.textContent)) ?? option;
        if (!option.isConnected) throw new Error(`The ${what} list changed before “${chosen}” could be chosen — choose it yourself.`);
      }
      option.scrollIntoView({ block: "nearest" });
      pointerClick(option);
      if (await confirmChoice(current, chosen, before)) { typed = false; return chosen; }
      // Some lists ignore pointer clicks and only answer the keyboard: walk to the exact option and press Enter.
      if (el.isConnected && await chooseByKeyboard(current(), chosen, before)) { typed = false; return chosen; }
      throw new Error(`Couldn't confirm ${what} was set to ${chosen} — choose it yourself.`);
    }
    throw new Error(ambiguous ? `Several ${what} choices match “${value}” (${ambiguous.join(", ")}) — choose the right one yourself.`
      : unavailable ? `“${unavailable}” can't be chosen in ${what} right now (the site disabled it) — choose it yourself.`
      : sawOptions ? `None of the ${what} choices match “${value}” — choose it yourself.`
      : `The ${what} list didn't open — choose “${value}” yourself.`);
  } catch (error) {
    // Leave the control as we found it: restore the search text and close the menu we opened.
    try {
      if (el.isConnected) {
        if (typed) typeInto(el as HTMLInputElement, typedBefore);
        // We typed into a searchable input and are giving up: leave it the way a person would, so a pending
        // search can't reopen the menu after we return.
        // (A page without system focus — background tab, headless — gets no native blur events, so send them too.)
        if (typed && isInput(el)) {
          const view = viewOf(el) as Realm;
          el.blur();
          el.dispatchEvent(new view.FocusEvent("blur"));
          el.dispatchEvent(new view.FocusEvent("focusout", { bubbles: true, composed: true }));
          await pause(80);
        }
        if (menuOpen(el, before)) { press(el, "Escape"); await pause(80); }
        // Not every widget honours Escape: a searchable input closes on blur, a click-toggled control on a second click.
        if (menuOpen(el, before)) {
          if (isInput(el)) el.blur();
          else if (!isSubmitLike(el)) el.click();
          await pause(80);
        }
      }
    } catch { /* best effort */ }
    throw error;
  }
}

export function currentValue(field: Field): string {
  if (field.kind === "radio") return radioChecked(field);
  if (field.kind === "checkbox") {
    const boxes = boxesOf(field);
    return boxes.length > 1 ? boxes.filter((g) => g.checked).map(optionText).join("; ") : boxes[0].checked ? "checked" : "";
  }
  if (field.segments) return dateValue(field);
  if (field.prompt) return selectedTexts(field.prompt).join("; ");
  if (field.kind === "combobox" || isSelect(field.element)) return shownValue(field.element);
  if (!isControl(field.element)) return squash(field.element.textContent);
  return field.element.value;
}

export type WriteOutcome = { expected: string; check: () => boolean };

export async function writeField(fieldId: string, field: Field, value: string, key?: ChoiceKey): Promise<WriteOutcome> {
  if (field.segments) return writeDate(field, value);
  if (field.kind === "checkbox") return writeCheckbox(field, value);
  if (field.prompt) {
    const chosen = await choosePrompt(field, value);
    const box = field.prompt;
    return { expected: chosen, check: () => chosen.split("; ").every((c) => promptShows(box, c)) };
  }
  if (field.kind === "radio" && field.aria) {
    const target = normalize(value);
    const opts = field.aria;
    const choice = opts.find((o) => normalize(ariaOptionText(o)) === target) ?? opts.find((o) => normalize(o.getAttribute("data-value") ?? o.getAttribute("data-v") ?? o.getAttribute("value") ?? "") === target);
    if (!choice) throw new Error("No matching choice was found.");
    if (!ariaChecked(choice)) { if (isSubmitLike(choice)) throw new Error("This choice is a submit button; choose it yourself."); pointerClick(choice); }
    return { expected: ariaOptionText(choice), check: () => ariaChecked(choice) };
  }
  if (field.kind === "radio") {
    const target = normalize(value);
    const radio = field.group!.find((g) => normalize(optionText(g)) === target) ?? field.group!.find((g) => normalize(g.value) === target);
    if (!radio) throw new Error("No matching choice was found.");
    if (!radio.checked) radio.click();
    return { expected: optionText(radio), check: () => radio.checked };
  }
  if (isSelect(field.element)) {
    const select = field.element;
    const { index, text } = selectOption(select, value, key);
    return { expected: text, check: () => select.selectedIndex === index && squash(select.options[index]?.text) === text };
  }
  if (field.kind === "combobox") {
    const chosen = await chooseFromMenu(fieldId, field.element as HTMLElement, value, key);
    return { expected: chosen, check: () => showsChoice(state.fields.get(fieldId)?.element ?? field.element, chosen) };
  }
  const input = field.element as HTMLInputElement | HTMLTextAreaElement;
  setNativeValue(input, value);
  return { expected: value, check: () => normalize(input.value) === normalize(value) };
}

// ----- segmented dates (Workday MM / YYYY boxes and similar) -----

export function segmentSignal(input: Element): string {
  return `${input.getAttribute("data-automation-id") ?? ""} ${input.getAttribute("aria-label") ?? ""} ${input.getAttribute("placeholder") ?? ""} ${input.getAttribute("name") ?? ""} ${input.id}`;
}

/** Groups of 2–3 inputs that are the month / day / year boxes of one date, with the wrapper that holds only them. */
export function dateGroups(scope: ParentNode): Array<{ wrapper: HTMLElement; segments: Segment[] }> {
  const out: Array<{ wrapper: HTMLElement; segments: Segment[] }> = [];
  const taken = new Set<Element>();
  // Workday: a dateInputWrapper holds one to three dateSection*-input boxes (Education uses a year-only box).
  for (const wrapper of Array.from(scope.querySelectorAll<HTMLElement>("[data-automation-id='dateInputWrapper'], [data-automation-id='dateWidgetInputBox']"))) {
    if (wrapper.parentElement?.closest("[data-automation-id='dateInputWrapper']")) continue;
    const segments = Array.from(wrapper.querySelectorAll<HTMLInputElement>("input[data-automation-id^='dateSection']"))
      .map((el) => ({ part: segmentPart(segmentSignal(el))!, el })).filter((s) => s.part);
    if (!segments.length || new Set(segments.map((s) => s.part)).size !== segments.length) continue;
    segments.forEach((s) => taken.add(s.el));
    out.push({ wrapper, segments });
  }
  for (const input of Array.from(scope.querySelectorAll<HTMLInputElement>("input"))) {
    if (taken.has(input) || !["text", "number", "tel"].includes(input.type.toLowerCase()) || !segmentPart(segmentSignal(input))) continue;
    let node: HTMLElement | null = input.parentElement;
    for (let depth = 0; node && depth < 4 && !node.matches("form, body, html, fieldset"); depth += 1, node = node.parentElement) {
      const all = Array.from(node.querySelectorAll<HTMLElement>("input:not([type=hidden]), select, textarea, button[aria-haspopup], [role=combobox]"));
      if (all.length > 3) break;
      if (all.length < 2) continue;
      const parts = all.map((el) => (isInput(el) ? segmentPart(segmentSignal(el)) : undefined));
      if (parts.some((p) => !p) || new Set(parts).size !== parts.length || !parts.includes("y")) break;
      const segments = all.map((el, i) => ({ part: parts[i]!, el: el as HTMLInputElement }));
      segments.forEach((s) => taken.add(s.el));
      out.push({ wrapper: node, segments });
      break;
    }
  }
  return out;
}

export function dateValue(field: Field): string {
  const raw = field.segments!.map((s) => s.el.value.trim());
  return raw.some((v) => /\d/.test(v)) ? raw.join("/") : "";
}

/** Types a segment the way a person would: one key at a time, so masked spin-button boxes accept it. */
export function typeSegment(el: HTMLInputElement, text: string) {
  const view = viewOf(el) as Realm;
  const setter = Object.getOwnPropertyDescriptor(view.HTMLInputElement.prototype, "value")?.set;
  const set = (v: string) => { if (setter) setter.call(el, v); else el.value = v; };
  el.focus({ preventScroll: true });
  set("");
  el.dispatchEvent(new view.InputEvent("input", { bubbles: true, composed: true, inputType: "deleteContentBackward" }));
  let typed = "";
  for (const ch of text) {
    const init = { key: ch, code: `Digit${ch}`, keyCode: 48 + Number(ch), which: 48 + Number(ch), bubbles: true, cancelable: true, composed: true };
    const go = el.dispatchEvent(new view.KeyboardEvent("keydown", init));
    el.dispatchEvent(new view.KeyboardEvent("keypress", { ...init, charCode: 48 + Number(ch) }));
    typed += ch;
    // A widget that handled the key itself (preventDefault) keeps its own value; otherwise set it like typing would.
    if (go && el.value !== typed) set(typed);
    el.dispatchEvent(new view.InputEvent("input", { bubbles: true, composed: true, inputType: "insertText", data: ch }));
    el.dispatchEvent(new view.KeyboardEvent("keyup", init));
  }
  el.dispatchEvent(new view.Event("change", { bubbles: true, composed: true }));
  el.dispatchEvent(new view.FocusEvent("blur"));
  el.dispatchEvent(new view.FocusEvent("focusout", { bubbles: true, composed: true }));
}

export function writeDate(field: Field, value: string): WriteOutcome {
  const parts = parseDateValue(value);
  if (!parts) throw new Error(`“${value.slice(0, 30)}” isn't a date this field can take — enter it yourself.`);
  const segs = field.segments!;
  if (segs.some((s) => segmentText(s.part, parts) === undefined)) throw new Error("This date needs a month or day that the value doesn't have — enter it yourself.");
  for (const s of segs) typeSegment(s.el, segmentText(s.part, parts)!);
  const order = segs.map((s) => s.part);
  return {
    expected: renderDate(order, parts),
    check: () => segs.every((s) => s.el.isConnected && Number(s.el.value.replace(/\D/g, "")) === Number(segmentText(s.part, parts))),
  };
}

/** Empties a segment with Backspace presses (masked boxes ignore a programmatic empty value). */
export function clearSegment(el: HTMLInputElement) {
  const view = viewOf(el) as Realm;
  const setter = Object.getOwnPropertyDescriptor(view.HTMLInputElement.prototype, "value")?.set;
  el.focus({ preventScroll: true });
  for (let i = 0; i < 8 && el.value; i += 1) {
    const init = { key: "Backspace", code: "Backspace", keyCode: 8, which: 8, bubbles: true, cancelable: true, composed: true };
    const go = el.dispatchEvent(new view.KeyboardEvent("keydown", init));
    if (go) { const v = el.value.slice(0, -1); if (setter) setter.call(el, v); else el.value = v; }
    el.dispatchEvent(new view.InputEvent("input", { bubbles: true, composed: true, inputType: "deleteContentBackward" }));
    el.dispatchEvent(new view.KeyboardEvent("keyup", init));
  }
  el.dispatchEvent(new view.Event("change", { bubbles: true, composed: true }));
  el.dispatchEvent(new view.FocusEvent("blur"));
}

export function restoreDate(field: Field, original: string) {
  const values = original ? original.split("/") : [];
  field.segments!.forEach((s, i) => {
    const want = values[i] ?? "";
    if (s.el.value.trim() === want) return;
    if (want && /^\d+$/.test(want)) typeSegment(s.el, want); else clearSegment(s.el);
  });
}

// ----- Workday-style multi-select prompts ("How did you hear about us", School, Field of study) -----

export const PROMPT_BOX = "[data-automation-id='multiselectInputContainer'], [data-automation-id='multiSelectContainer'], [data-uxi-widget-type='multiselect'], [data-uxi-widget-type='selectinput']";
export const PROMPT_OPTION = "[data-automation-id='promptOption'], [data-automation-id='menuItem'], [role=option]";
export const SELECTED_ITEM = "[data-automation-id='selectedItem'], [data-automation-id='selectedItemList'] [role=option]";

/** The widget a search input belongs to when it is a prompt (search, then pick from a pop-up list). */
export function promptContainer(el: Element): HTMLElement | undefined {
  if (!isInput(el)) return undefined;
  const inBox = el.closest(PROMPT_BOX);
  const search = el.getAttribute("data-automation-id") === "searchBox";
  if (!inBox && !search) return undefined;
  return (el.closest<HTMLElement>("[data-automation-id^='formField']") ?? el.closest<HTMLElement>("[data-automation-id='multiSelectContainer']") ?? (inBox as HTMLElement | null)?.parentElement ?? el.parentElement) ?? undefined;
}

export const promptLabelOf = (el: Element) => squash(el.getAttribute("data-automation-label")) || optionLabel(el);

export function selectedTexts(box: HTMLElement): string[] {
  return Array.from(box.querySelectorAll<HTMLElement>(SELECTED_ITEM)).filter(isVisible)
    .map((item) => { const opt = item.matches("[data-automation-id='promptOption']") ? item : item.querySelector("[data-automation-id='promptOption']"); return opt ? promptLabelOf(opt) : (squash(item.getAttribute("data-automation-label")) || ownText(item)); })
    .filter(Boolean);
}

export function promptShows(box: HTMLElement, text: string): boolean {
  const want = normChoice(text);
  return selectedTexts(box).some((t) => { const n = normChoice(t); return n === want || (want.length >= 3 && n.includes(want)); });
}

/** Visible prompt options outside the widget's own "selected" list (the pop-up is often a portal at the end of <body>). */
export function promptOptions(box: HTMLElement): HTMLElement[] {
  return menuRoots(box).flatMap((root) => Array.from(root.querySelectorAll<HTMLElement>(PROMPT_OPTION)))
    .filter((o) => isVisible(o) && !o.closest(SELECTED_ITEM) && !o.closest("[data-automation-id='selectedItemList']") && enabledOption(o))
    // an option row that wraps another option (Workday nests promptOption inside menuItem) counts once
    .filter((o, _, all) => !all.some((p) => p !== o && o.contains(p)));
}

export async function waitPromptOptions(box: HTMLElement, stale: Set<Element>, ms: number): Promise<HTMLElement[]> {
  const start = Date.now();
  let sig = ""; let since = 0; let last: HTMLElement[] = [];
  while (Date.now() - start < ms) {
    const opts = promptOptions(box).filter((o) => !stale.has(o));
    if (opts.length) {
      const s = opts.map((o) => o.textContent).join("\u0001");
      if (s !== sig) { sig = s; since = Date.now(); last = opts; } else if (Date.now() - since >= 200) return opts;
    }
    await pause(60);
  }
  return last.filter((o) => o.isConnected);
}

/**
 * Chooses one or more values ("A; B", or a path "Job Board > LinkedIn") in a prompt: search for the value, pick
 * the matching option, and walk into a category when the pick opens a sub-list. Verified by the chosen chip.
 */
export async function choosePrompt(field: Field, value: string): Promise<string> {
  const box = field.prompt!;
  const input = field.element as HTMLInputElement;
  const what = fieldName(input);
  const done: string[] = [];
  try {
    for (const want of value.split(/\s*[;\n]\s*/).filter(Boolean)) {
      if (promptShows(box, want)) { done.push(want); continue; }
      const path = want.split(/\s*>\s*/).filter(Boolean);
      const leaf = path[path.length - 1];
      let chosen: string | undefined;
      for (const attempt of [leaf, ""]) {
        // First search for the leaf; if that finds nothing, open the full list and walk the path.
        input.scrollIntoView({ block: "center" });
        input.focus({ preventScroll: true });
        typeInto(input, attempt);
        if (attempt) press(input, "Enter"); else { pointerClick(input); press(input, "ArrowDown"); }
        let stale = new Set<Element>();
        const steps = attempt ? [leaf, leaf, leaf] : [...path, leaf];
        for (let level = 0; level < Math.min(steps.length, 4) && !chosen; level += 1) {
          const options = await waitPromptOptions(box, stale, 2500);
          if (!options.length) break;
          const texts = options.map(promptLabelOf);
          const target = attempt ? leaf : steps[level];
          const pick = pickFromTexts(texts, texts, target);
          if (!pick || "ambiguous" in pick) {
            if (pick && "ambiguous" in pick) throw new Error(`Several ${what} choices match “${target}” (${pick.ambiguous.slice(0, 4).join(", ")}) — choose it yourself.`);
            break;
          }
          const option = options[pick.index];
          const clickable = option.querySelector<HTMLElement>("input[type=radio], input[type=checkbox]") ?? option;
          stale = new Set(options);
          pointerClick(clickable);
          await pause(350);
          if (promptShows(box, pick.text)) chosen = pick.text;
        }
        if (chosen) break;
      }
      if (!chosen) throw new Error(`None of the ${what} choices match “${want}” — choose it yourself.`);
      done.push(chosen);
    }
  } finally {
    try {
      if (input.isConnected && input.value) typeInto(input, "");
      press(input, "Escape");
      input.blur();
      input.dispatchEvent(new (viewOf(input) as Realm).FocusEvent("focusout", { bubbles: true, composed: true }));
    } catch { /* best effort */ }
  }
  return done.join("; ");
}

/** Removes chips the engine chose (undo). Only presses the chip's own remove button. */
export async function clearPrompt(field: Field, keep: string): Promise<boolean> {
  const box = field.prompt!;
  const keepSet = new Set(keep.split(/\s*;\s*/).filter(Boolean).map(normChoice));
  for (const item of Array.from(box.querySelectorAll<HTMLElement>(SELECTED_ITEM))) {
    const opt = item.querySelector("[data-automation-id='promptOption']") ?? item;
    if (keepSet.has(normChoice(promptLabelOf(opt)))) continue;
    const remove = item.querySelector<HTMLElement>("[data-automation-id='DELETE_charm'], [aria-label*='remove' i], [aria-label*='delete' i], [data-automation-id*='delete' i]");
    if (!remove || isSubmitLike(remove)) return false;
    pointerClick(remove);
    await pause(200);
  }
  return true;
}

// ----- tick boxes -----

export function clickBox(input: HTMLInputElement) {
  if (isVisible(input)) input.click();
  else (Array.from(input.labels ?? []).find(isVisible) ?? input).click();
}

export const YES = /^(true|yes|y|checked|check|on|1|agree|tick|ticked|x)$/i;
export const NO = /^(false|no|n|unchecked|uncheck|off|0|untick|unticked)$/i;

export function writeCheckbox(field: Field, value: string): WriteOutcome {
  const group = field.group && field.group.length > 1 ? field.group : undefined;
  if (group) {
    const wants = value.split(/\s*[;\n]\s*/).map(normalize).filter(Boolean);
    const targets = group.filter((g) => wants.includes(normalize(optionText(g))) || wants.includes(normalize(g.value)));
    if (!wants.length || targets.length < wants.length) throw new Error("No matching choice was found.");
    for (const g of group) if (g.checked !== targets.includes(g)) clickBox(g);
    return { expected: targets.map(optionText).join("; "), check: () => group.every((g) => g.checked === targets.includes(g)) };
  }
  const box = field.element as HTMLInputElement;
  const v = value.trim();
  const want = YES.test(v) ? true : NO.test(v) ? false : undefined;
  if (want === undefined) throw new Error(`“${v.slice(0, 30)}” isn't a yes/no answer for a tick box.`);
  if (box.checked !== want) clickBox(box);
  return { expected: want ? "checked" : "", check: () => box.checked === want };
}

export const boxesOf = (field: Field) => (field.group?.length ? field.group : [field.element as HTMLInputElement]);

export function restoreBoxes(field: Field, checked: boolean[]) {
  boxesOf(field).forEach((g, i) => { if (checked[i] !== undefined && g.checked !== checked[i]) clickBox(g); });
}
