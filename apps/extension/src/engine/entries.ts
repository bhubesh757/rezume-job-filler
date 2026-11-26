// Page engine — Repeating sections (Work Experience / Education / Websites) for Autopilot.
import type { ChoiceKey } from "../features/autofill/option-pick";
import { classifyNavButton } from "../features/autofill/page-nav";
import { entryFieldKey, entryIndexOfHeading, isAddControl, isEntrySave, sectionOfHeading } from "./repeaters";
import type { EntryValues, RepeaterSection } from "./repeaters";
import { isSelect, isTextarea, isInput, pause, OUR_UI } from "./core";
import { roots, scannedByParent, isVisible, ownText, shownValue, boxVisible, controlText } from "./dom";
import { fill, finishFill, type FillItem } from "./fill";
import { normLabel } from "./page";
import { discover } from "./scan";
import { isSubmitLike } from "./write";

// ----- repeating sections: Work Experience / Education / Websites -----

export const WORKDAY_SECTION: Record<RepeaterSection, string> = {
  experience: "[data-automation-id='workExperienceSection']",
  education: "[data-automation-id='educationSection']",
  websites: "[data-automation-id='websiteSection'], [data-automation-id='websitesSection']",
};
export const SECTION_NAME: Record<RepeaterSection, string> = { experience: "Work Experience", education: "Education", websites: "Websites" };
export const HEADING_SEL = "h1, h2, h3, h4, h5, legend, [role=heading]";

export function entryControls(scope: ParentNode): HTMLElement[] {
  return Array.from(scope.querySelectorAll<HTMLElement>("input:not([type=hidden]):not([type=button]):not([type=submit]):not([type=file]), select, textarea, button[aria-haspopup=listbox], [role=combobox]"))
    .filter((el) => (isInput(el) && ["checkbox", "radio"].includes(el.type) ? boxVisible(el) : isVisible(el)) && !(el as HTMLInputElement).disabled);
}

export function addControls(scope: ParentNode): HTMLElement[] {
  return Array.from(scope.querySelectorAll<HTMLElement>("button, [role=button], input[type=button]"))
    .filter((el) => isVisible(el) && !(el as HTMLButtonElement).disabled && el.getAttribute("aria-disabled") !== "true" && isAddControl(controlText(el)) && !el.closest(OUR_UI));
}

export function findSection(section: RepeaterSection): HTMLElement | undefined {
  for (const root of roots()) {
    const wd = Array.from(root.querySelectorAll<HTMLElement>(WORKDAY_SECTION[section])).find(isVisible);
    if (wd) return wd;
  }
  for (const root of roots()) {
    for (const h of Array.from(root.querySelectorAll<HTMLElement>(HEADING_SEL))) {
      if (!isVisible(h) || sectionOfHeading(ownText(h)) !== section || entryIndexOfHeading(ownText(h)) !== undefined) continue;
      let node: HTMLElement | null = h.parentElement;
      for (let depth = 0; node && depth < 6 && !node.matches("body, html, main, form"); depth += 1, node = node.parentElement) {
        const other = Array.from(node.querySelectorAll<HTMLElement>(HEADING_SEL)).some((x) => { const kind = sectionOfHeading(ownText(x)); return x !== h && isVisible(x) && kind !== undefined && kind !== section; });
        const footer = Array.from(node.querySelectorAll<HTMLElement>("button, input[type=submit]")).some((b) => isVisible(b) && classifyNavButton(controlText(b)) !== "other");
        if (other || footer) break;
        if (addControls(node).length || entryControls(node).length) return node;
      }
    }
  }
  return undefined;
}

/** The entries already in a section: blocks headed "Work Experience 1/2…", else fieldsets / groups, else the section itself. */
export function entryGroups(section: HTMLElement): HTMLElement[] {
  const numbered = Array.from(section.querySelectorAll<HTMLElement>(`${HEADING_SEL}, [data-automation-id*='panelHeader' i]`)).filter((h) => isVisible(h) && entryIndexOfHeading(ownText(h)) !== undefined);
  if (numbered.length) {
    return numbered.map((h) => {
      let node = h.parentElement!;
      while (node.parentElement && node.parentElement !== section && section.contains(node.parentElement)
        && numbered.filter((x) => node.parentElement!.contains(x)).length === 1) node = node.parentElement;
      return node;
    }).filter((g, i, all) => all.indexOf(g) === i);
  }
  const groups = Array.from(section.querySelectorAll<HTMLElement>("fieldset, [role=group]")).filter((g) => isVisible(g) && entryControls(g).length >= 2);
  if (groups.length) return groups.filter((g) => !groups.some((o) => o !== g && o.contains(g)));
  return entryControls(section).length ? [section] : [];
}

export function groupHasValues(group: HTMLElement): boolean {
  return entryControls(group).some((el) => {
    if (isInput(el) && ["checkbox", "radio"].includes(el.type)) return false;
    if (isSelect(el)) return el.selectedIndex > 0 && Boolean(el.value);
    if (isInput(el) || isTextarea(el)) return Boolean(el.value.trim());
    return Boolean(shownValue(el));
  });
}

export type EntryResult = { index: number; ok: boolean; action: "filled" | "kept" | "added" | "skipped"; filled: string[]; failed: Array<{ question: string; reason: string }>; reason?: string };

export const ENTRY_CHOICE_KEY: Partial<Record<string, ChoiceKey>> = { degree: "degree" };

export async function fillEntryGroup(group: HTMLElement, section: RepeaterSection, values: EntryValues): Promise<Omit<EntryResult, "index" | "action">> {
  const descriptors = discover([group], true);
  const items: Array<FillItem & { entryKey: string }> = [];
  const names = new Map<string, string>();
  const current = /^(true|yes|1)$/i.test(values.current ?? "");
  for (const d of descriptors) {
    if (d.qclass === "secret" || d.hasValue) continue;
    const key = entryFieldKey(d.question || d.label.split(" · ")[0], section);
    if (!key) continue;
    let value = values[key] ?? "";
    if (key === "current") value = current ? "checked" : "";
    if (key === "endDate" && current) continue;
    if (!value.trim()) continue;
    if (d.kind === "checkbox" && key !== "current") continue;
    items.push({ fieldId: d.id, value, key: ENTRY_CHOICE_KEY[key], entryKey: key });
    names.set(d.id, d.question || key);
  }
  // "I currently work here" first: it often hides the "To" date.
  items.sort((a, b) => Number(b.entryKey === "current") - Number(a.entryKey === "current"));
  const { results } = await fill(items.map(({ entryKey: _k, ...item }) => item), false);
  const filled = results.filter((r) => r.ok).map((r) => names.get(r.fieldId) ?? r.fieldId);
  const failed = results.filter((r) => !r.ok).map((r) => ({ question: names.get(r.fieldId) ?? r.fieldId, reason: r.reason ?? "" }));
  // An inline editor's own Save (never one that would send the whole form).
  const saves = Array.from(group.querySelectorAll<HTMLElement>("button, [role=button]")).filter((b) => isVisible(b) && isEntrySave(controlText(b)) && !(b as HTMLButtonElement).disabled);
  let reason: string | undefined;
  if (saves.length === 1 && filled.length) {
    const save = saves[0];
    if (isSubmitLike(save) || classifyNavButton(controlText(save)) === "submit") reason = "Its Save could send the whole form, so press it yourself.";
    else { save.click(); await pause(400); }
  } else if (saves.length > 1) reason = "It has more than one Save button, so press the right one yourself.";
  return { ok: failed.length === 0 && items.length > 0, filled, failed, ...(reason ? { reason } : {}) };
}

/**
 * Fills a repeating section from the given entries: fills empty entries already shown, presses the section's
 * Add / Add Another for the rest (only a control that cannot submit the form), and leaves entries that already
 * hold values alone. Added entries are not removed by undo; their values are.
 */
export async function fillEntries(section: RepeaterSection, entries: EntryValues[]): Promise<{ ok: boolean; added: number; results: EntryResult[]; reason?: string }> {
  if (scannedByParent()) return { ok: false, added: 0, results: [], reason: "This frame is part of its parent page." };
  if (!SECTION_NAME[section]) return { ok: false, added: 0, results: [], reason: "Unknown section." };
  let sec = findSection(section);
  if (!sec) return { ok: false, added: 0, results: [], reason: `No ${SECTION_NAME[section]} section was found on this page.` };
  const results: EntryResult[] = [];
  let added = 0;
  for (let i = 0; i < entries.length && i < 12; i += 1) {
    let groups = entryGroups(sec);
    let action: EntryResult["action"] = "filled";
    if (!groups[i]) {
      const adds = addControls(sec).filter((b) => !groups.some((g) => g.contains(b) && g !== sec));
      const add = adds.length ? adds[adds.length - 1] : undefined;
      if (!add) { results.push({ index: i, ok: false, action: "skipped", filled: [], failed: [], reason: "The section shows no Add button." }); break; }
      if (isSubmitLike(add)) { results.push({ index: i, ok: false, action: "skipped", filled: [], failed: [], reason: "Its Add button could send the whole form, so press it yourself." }); break; }
      if (new Set(adds.map((a) => normLabel(controlText(a)))).size > 1 && adds.length > 1) { results.push({ index: i, ok: false, action: "skipped", filled: [], failed: [], reason: "It has more than one Add button, so press the right one yourself." }); break; }
      const count = groups.length;
      add.scrollIntoView({ block: "center" });
      add.click();
      for (let t = 0; t < 30; t += 1) {
        await pause(100);
        sec = findSection(section) ?? sec;
        groups = entryGroups(sec);
        if (groups.length > count && entryControls(groups[groups.length - 1]).length) break;
      }
      if (groups.length <= count) { results.push({ index: i, ok: false, action: "skipped", filled: [], failed: [], reason: "The page opened no new entry." }); break; }
      added += 1;
      action = "added";
    } else if (groupHasValues(groups[i])) {
      results.push({ index: i, ok: true, action: "kept", filled: [], failed: [], reason: "This entry already has values; left as it is." });
      continue;
    }
    const group = groups[i] ?? groups[groups.length - 1];
    const r = await fillEntryGroup(group, section, entries[i]);
    results.push({ index: i, action, ...r });
  }
  finishFill();
  return { ok: results.length > 0 && results.every((r) => r.ok), added, results };
}
