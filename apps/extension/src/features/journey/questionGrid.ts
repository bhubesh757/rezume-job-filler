// Question grid helpers (#6): one cell per question, live updates from RJF_FILL_PROGRESS, counts and summaries. Pure.
import type { BadgeSource, FillProgressEvent, QuestionCell, QuestionState } from "./contracts";

/** Background prefixes field ids with the frame ("0|rjf-3"); the page engine may report the local id ("rjf-3"). */
export const FRAME_SEP = "|";
const local = (id: string) => (id.includes(FRAME_SEP) ? id.slice(id.indexOf(FRAME_SEP) + 1) : id);

/** True when two ids name the same field, with or without the frame prefix. */
export function sameField(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  const aPrefixed = a.includes(FRAME_SEP);
  const bPrefixed = b.includes(FRAME_SEP);
  if (aPrefixed && bPrefixed) return false; // both carry a frame: they must match exactly
  return local(a) === local(b);
}

/** Index of the cell for `fieldId`: an exact match wins over a prefix-insensitive one. */
export function findCell(cells: QuestionCell[], fieldId: string): number {
  const exact = cells.findIndex((c) => c.fieldId === fieldId);
  return exact >= 0 ? exact : cells.findIndex((c) => sameField(c.fieldId, fieldId));
}

export const QUESTION_STATES: QuestionState[] = ["empty", "filling", "filled", "ai", "check", "required", "file", "done"];

/** Colour tone, icon and words per state. Icons are text glyphs so the meaning never rests on colour alone. */
export const STATE_META: Record<QuestionState, { icon: string; label: string; tone: "idle" | "work" | "ok" | "look" | "you" | "file" }> = {
  empty: { icon: "·", label: "Not filled yet", tone: "idle" },
  filling: { icon: "…", label: "Filling now", tone: "work" },
  filled: { icon: "✓", label: "Filled", tone: "ok" },
  ai: { icon: "✦", label: "Suggested, check it", tone: "look" },
  check: { icon: "?", label: "Please check", tone: "look" },
  required: { icon: "!", label: "Needs your answer", tone: "you" },
  file: { icon: "⇪", label: "File upload", tone: "file" },
  done: { icon: "✔", label: "Confirmed", tone: "ok" },
};

/** States that mean a value is in the field. */
export const FILLED_STATES: QuestionState[] = ["filled", "ai", "check", "done"];

export function isQuestionState(value: unknown): value is QuestionState {
  return typeof value === "string" && (QUESTION_STATES as string[]).includes(value);
}

/** Type guard for the content script's broadcast. */
export function isFillProgressEvent(m: unknown): m is FillProgressEvent {
  if (!m || typeof m !== "object") return false;
  const r = m as Record<string, unknown>;
  return r.type === "RJF_FILL_PROGRESS" && typeof r.fieldId === "string" && r.fieldId.length > 0 && typeof r.question === "string"
    && isQuestionState(r.state) && typeof r.elapsedMs === "number" && Number.isFinite(r.elapsedMs) && r.elapsedMs >= 0;
}

/** Applies one progress event: updates the matching cell, or appends a new one (a question we had not read). */
export function applyProgress(cells: QuestionCell[], event: Pick<FillProgressEvent, "fieldId" | "question" | "state" | "source">): QuestionCell[] {
  const i = findCell(cells, event.fieldId);
  if (i < 0) {
    return [...cells, { fieldId: event.fieldId, question: event.question || "Question", state: event.state, ...(event.source ? { source: event.source } : {}) }];
  }
  const cell = cells[i];
  // A confirmed answer stays confirmed unless the page reports it being refilled.
  if (cell.state === "done" && event.state !== "filling" && event.state !== "done") return cells;
  const next: QuestionCell = { ...cell, state: event.state, question: cell.question || event.question, ...(event.source ? { source: event.source as BadgeSource } : {}) };
  if (next.state === cell.state && next.source === cell.source && next.question === cell.question) return cells;
  return cells.map((c, j) => (j === i ? next : c));
}

export interface GridCounts { total: number; filled: number; needsYou: number; toCheck: number; filling: number; empty: number; files: number; done: number }

export function gridCounts(cells: QuestionCell[]): GridCounts {
  const n = (s: QuestionState) => cells.filter((c) => c.state === s).length;
  return {
    total: cells.length,
    filled: cells.filter((c) => FILLED_STATES.includes(c.state)).length,
    needsYou: n("required"),
    toCheck: n("ai") + n("check"),
    filling: n("filling"),
    empty: n("empty"),
    files: n("file"),
    done: n("done"),
  };
}

/** "9.4 s", "12 s", "1 min 5 s". */
export function formatSeconds(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "0 s";
  const s = ms / 1000;
  if (s < 10) return `${(Math.round(s * 10) / 10).toFixed(1)} s`;
  if (s < 60) return `${Math.round(s)} s`;
  const whole = Math.round(s);
  const min = Math.floor(whole / 60);
  const rest = whole % 60;
  return rest ? `${min} min ${rest} s` : `${min} min`;
}

/** "12 of 16 filled · 9.4 s" (time only once something has been timed). */
export function gridSummary(cells: QuestionCell[], elapsedMs?: number): string {
  const c = gridCounts(cells);
  if (!c.total) return "No questions read yet";
  const base = `${c.filled} of ${c.total} filled`;
  return elapsedMs && elapsedMs > 0 ? `${base} · ${formatSeconds(elapsedMs)}` : base;
}

/** Longer text summary for screen readers and the status line. */
export function gridSpokenSummary(cells: QuestionCell[], elapsedMs?: number): string {
  const c = gridCounts(cells);
  if (!c.total) return "No questions read yet.";
  const parts = [gridSummary(cells, elapsedMs)];
  if (c.filling) parts.push(`${c.filling} filling now`);
  if (c.needsYou) parts.push(`${c.needsYou} need${c.needsYou === 1 ? "s" : ""} your answer`);
  if (c.toCheck) parts.push(`${c.toCheck} to check`);
  if (c.files) parts.push(`${c.files} file upload${c.files === 1 ? "" : "s"}`);
  if (c.empty) parts.push(`${c.empty} not filled`);
  return `${parts.join(", ")}.`;
}

const SOURCE_WORDS: Partial<Record<BadgeSource, string>> = { profile: "from your profile", answer: "from a saved answer", ai: "AI suggestion", user: "your answer", resume: "résumé file" };

/** aria-label for one cell, e.g. "Question 3: Email. Filled, from your profile." */
export function cellAriaLabel(cell: QuestionCell, index: number): string {
  const q = (cell.question || "Question").replace(/\s+/g, " ").trim().slice(0, 120);
  const from = cell.source && SOURCE_WORDS[cell.source] ? `, ${SOURCE_WORDS[cell.source]}` : "";
  const req = cell.required && cell.state !== "required" ? " Required." : "";
  return `Question ${index + 1}: ${q}. ${STATE_META[cell.state].label}${from}.${req}`;
}

/** Elapsed time from the latest progress event (events carry ms since the fill started). */
export function latestElapsed(previous: number, event: Pick<FillProgressEvent, "elapsedMs">): number {
  return Math.max(previous, Number.isFinite(event.elapsedMs) ? event.elapsedMs : 0);
}
