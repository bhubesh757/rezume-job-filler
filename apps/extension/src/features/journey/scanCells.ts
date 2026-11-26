// Turns a form scan (and the panel's own fill results) into question cells for the grid. Pure.
import type { AnswerSource } from "../autofill/contracts";
import type { QuestionCell, QuestionState } from "./contracts";

interface FieldLike { id: string; label: string; question?: string; required: boolean }
interface CandidateLike { fieldId: string; label: string; required: boolean; selected: boolean; value: string; confidence: number; source: AnswerSource }
interface SkippedLike { fieldId: string; reason: string }
interface FileLike { id: string; label: string; required: boolean }

/** Confidence at which a filled value needs no second look (README: auto-fill only >= 0.90). */
export const SURE = 0.9;

const questionOf = (field: FieldLike | undefined, fallback: string) =>
  (field?.question || field?.label.split(" · ")[0] || fallback || "Question").replace(/\s*\*$/, "").trim();

/** One cell per question read: upload fields as "file", unanswerable required ones as "required", the rest "empty". */
export function cellsFromScan(fields: FieldLike[], candidates: CandidateLike[], skipped: SkippedLike[], files: FileLike[] = []): QuestionCell[] {
  const cells: QuestionCell[] = [];
  const seen = new Set<string>();
  for (const field of fields) {
    if (seen.has(field.id)) continue;
    seen.add(field.id);
    const candidate = candidates.find((c) => c.fieldId === field.id);
    const skip = skipped.find((s) => s.fieldId === field.id);
    const alreadyHasValue = Boolean(skip && /already contains/.test(skip.reason));
    let state: QuestionState = "empty";
    if (alreadyHasValue) state = "filled";
    else if (!candidate && field.required) state = "required";
    cells.push({
      fieldId: field.id, question: questionOf(field, candidate?.label ?? ""), state,
      ...(candidate ? { source: candidate.source, confidence: candidate.confidence } : {}),
      ...(field.required ? { required: true } : {}),
    });
  }
  for (const file of files) {
    if (seen.has(file.id)) continue;
    seen.add(file.id);
    cells.push({ fieldId: file.id, question: file.label || "File upload", state: "file", ...(file.required ? { required: true } : {}) });
  }
  return cells;
}

/** State of a cell after the panel filled it: AI values and unsure matches need a look. */
export function stateAfterFill(candidate: Pick<CandidateLike, "source" | "confidence">, ok: boolean, required: boolean): QuestionState {
  if (!ok) return required ? "required" : "check";
  if (candidate.source === "ai") return "ai";
  return candidate.confidence >= SURE ? "filled" : "check";
}
