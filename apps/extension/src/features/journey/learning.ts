// Silent learning, panel side (#9). Pure helpers: values the user typed are collected while they work on a page and
// learned once, when they leave it (Next, their own Submit, or another job) — not before they have typed anything.
import type { UserValue } from "./contracts";

/** Latest value per field; a field the user cleared (no longer reported) is dropped. */
export function collectValues(previous: ReadonlyMap<string, UserValue>, latest: UserValue[], replace = true): Map<string, UserValue> {
  const next = new Map(replace ? [] : previous);
  for (const v of latest) if (v?.fieldId && v.value?.trim()) next.set(v.fieldId, v);
  return next;
}

export interface LearnedNote { count: number; host?: string; questions: string[] }

/** "Saved 2 answers you typed" with the first questions, for the undo note. */
export function learnedNoteText(note: LearnedNote): string {
  const n = note.count;
  const shown = note.questions.slice(0, 2).map((q) => `“${q.length > 40 ? `${q.slice(0, 39)}…` : q}”`).join(", ");
  return `Saved ${n} answer${n === 1 ? "" : "s"} you typed${shown ? `: ${shown}${n > 2 ? "…" : ""}` : ""}`;
}

export function hostOf(url: string | undefined): string | undefined {
  try { return url ? new URL(url).hostname : undefined; } catch { return undefined; }
}
