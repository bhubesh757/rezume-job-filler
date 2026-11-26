// Page engine — what the overlay says and how it looks (pure: no DOM, no chrome.*).
// Badge text mirrors badgeText() in features/journey/contracts.ts; it is copied (and unit-tested for parity) because
// content.js must not share a runtime module with the panel bundle (see vite.config.ts).
import type { BadgeSource, FieldMark, MarkKind, QuestionState } from "../features/journey/contracts";

export const MARK_KINDS: readonly MarkKind[] = ["filled", "needs", "check", "done", "required"];
export const BADGE_SOURCES: readonly BadgeSource[] = ["profile", "answer", "ai", "user", "resume"];
/** Below this confidence a filled value is drawn as "please look" (README: auto-fill only ≥ 0.90). */
export const SURE = 0.9;

/** Same wording as the contract's badgeText(). Our own words; never Rezifi's labels. */
export function markText(mark: Pick<FieldMark, "kind" | "source">): string {
  if (mark.kind === "needs") return "Needs you";
  if (mark.kind === "required") return "Required · needs you";
  if (mark.kind === "check") return "Please check";
  if (mark.kind === "done") return "Confirmed";
  switch (mark.source) {
    case "profile": return "From your profile";
    case "answer": return "Your saved answer";
    case "ai": return "Suggested · check";
    case "user": return "Confirmed";
    case "resume": return "Résumé attached";
    default: return "Filled for you";
  }
}

const isKind = (v: unknown): v is MarkKind => typeof v === "string" && (MARK_KINDS as readonly string[]).includes(v);
const isSource = (v: unknown): v is BadgeSource => typeof v === "string" && (BADGE_SOURCES as readonly string[]).includes(v);

/**
 * RJF_MARK_FIELDS payload → marks. Accepts v0.11 items ({fieldId, kind: "filled" | "needs"}) and v0.12 FieldMark
 * items; drops anything malformed (unknown kind, empty id); an unknown source is ignored, a confidence is clamped
 * to 0..1. One mark per field: the last one sent wins.
 */
export function normalizeMarks(raw: unknown): FieldMark[] {
  if (!Array.isArray(raw)) return [];
  const byId = new Map<string, FieldMark>();
  for (const item of raw.slice(0, 500)) {
    if (!item || typeof item !== "object") continue;
    const { fieldId, kind, source, confidence } = item as Record<string, unknown>;
    if (typeof fieldId !== "string" || !fieldId.trim() || !isKind(kind)) continue;
    const mark: FieldMark = { fieldId, kind };
    if (isSource(source)) mark.source = source;
    if (typeof confidence === "number" && Number.isFinite(confidence)) mark.confidence = Math.min(1, Math.max(0, confidence));
    byId.delete(fieldId);
    byId.set(fieldId, mark);
  }
  return [...byId.values()];
}

export interface MarkLook { icon: string; color: string; background: string; border: string; borderStyle: "solid" | "dashed" }

// One palette per kind (our own colours). "filled" has a cooler variant for AI suggestions, which still want a look.
const LOOKS: Record<MarkKind, MarkLook> = {
  filled: { icon: "✓", color: "#0f5a40", background: "#e2f6ec", border: "#93d3b4", borderStyle: "solid" },
  needs: { icon: "●", color: "#7c4608", background: "#fdf0dc", border: "#e9bd7f", borderStyle: "solid" },
  check: { icon: "?", color: "#6b4c00", background: "#fff6cf", border: "#d9b43c", borderStyle: "dashed" },
  required: { icon: "!", color: "#8f1f14", background: "#fde6e2", border: "#ef9f92", borderStyle: "solid" },
  done: { icon: "✔", color: "#21406e", background: "#e4edfb", border: "#9db8e6", borderStyle: "solid" },
};
const AI_LOOK: MarkLook = { icon: "✦", color: "#3f2f86", background: "#ece8fd", border: "#b5a7ef", borderStyle: "dashed" };

export function markLook(mark: Pick<FieldMark, "kind" | "source" | "confidence">): MarkLook {
  if (mark.kind === "filled" && mark.source === "ai") return AI_LOOK;
  const look = LOOKS[mark.kind];
  // A filled value we are not sure about gets a dashed edge (same colours) so it reads as "glance at this".
  if (mark.kind === "filled" && mark.confidence !== undefined && mark.confidence < SURE) return { ...look, borderStyle: "dashed" };
  return look;
}

/** The badge's visible text: icon and wording in one string (one element per badge in the overlay). */
export function badgeLabel(mark: Pick<FieldMark, "kind" | "source">): string {
  return `${markLook(mark).icon} ${markText(mark)}`;
}

// ---------- jump chip (#8) ----------

/** Which way the field is from the visible part of the page. */
export function chipArrow(top: number, bottom: number, viewportHeight: number): "↑" | "↓" | "→" {
  if (bottom <= 0) return "↑";
  if (top >= viewportHeight) return "↓";
  return "→";
}

/** "↑ Notice period · 3 left". Labels are trimmed to 40 characters; a count below 1 is left out. */
export function chipText(label: string, remaining: number, arrow: string = "↑"): string {
  const clean = label.replace(/\s+/g, " ").replace(/\s*\*\s*$/, "").trim() || "Next question";
  const short = clean.length > 40 ? `${clean.slice(0, 39).trimEnd()}…` : clean;
  const n = Number.isFinite(remaining) ? Math.floor(remaining) : 0;
  return n >= 1 ? `${arrow} ${short} · ${n} left` : `${arrow} ${short}`;
}

// ---------- fill progress (#6) ----------

/** State a field reaches after a fill attempt (FillProgressEvent.state). */
export function progressState(item: { source?: BadgeSource; confidence?: number }, ok: boolean, required = false): QuestionState {
  if (!ok) return required ? "required" : "check";
  if (item.source === "ai") return "ai";
  if (typeof item.confidence === "number" && item.confidence < SURE) return "check";
  return "filled";
}

/** Only known sources pass through to events and badges. */
export function cleanSource(v: unknown): BadgeSource | undefined {
  return isSource(v) ? v : undefined;
}
