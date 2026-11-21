// "New questions": fields the profile, saved answers and AI could not place, which the user can answer once and reuse.
import { fieldLabel, isSensitiveField, type AutofillCandidate, type ScannedField } from "./chrome-api";

const NO_MATCH = "No confident match to a profile fact";
const CHOICE = ["select", "radio", "combobox"];

export interface NewQuestion {
  fieldId: string;
  question: string;
  kind: "text" | "textarea" | "choice";
  options: string[];
  required: boolean;
}

/** Clean question text for display and storage (drops the " · context" suffix and trailing asterisk). */
export function questionText(field: ScannedField): string {
  return fieldLabel(field).split(" · ")[0].replace(/\s*\*\s*$/, "").trim().slice(0, 200);
}

/** Non-sensitive, empty fields with no profile, saved-answer or AI match. */
export function computeNewQuestions(fields: ScannedField[], candidates: Array<Pick<AutofillCandidate, "fieldId">>, skipped: Array<{ fieldId: string; reason: string }>): NewQuestion[] {
  const matched = new Set(candidates.map((c) => c.fieldId));
  const unmatched = new Set(skipped.filter((s) => s.reason === NO_MATCH).map((s) => s.fieldId));
  const seen = new Set<string>();
  const out: NewQuestion[] = [];
  for (const f of fields) {
    if (matched.has(f.id) || !unmatched.has(f.id) || f.hasValue || isSensitiveField(f)) continue;
    if (f.kind === "checkbox" || ["file", "password", "hidden", "checkbox"].includes(f.inputType ?? "")) continue;
    const question = questionText(f);
    if (!question || question === "Unlabeled field" || seen.has(question.toLowerCase())) continue;
    const choice = CHOICE.includes(f.kind ?? "");
    if (choice && !f.options?.length) continue;
    seen.add(question.toLowerCase());
    out.push({ fieldId: f.id, question, kind: choice ? "choice" : f.kind === "textarea" ? "textarea" : "text", options: choice ? f.options ?? [] : [], required: f.required });
  }
  return out;
}

/** The value to store, or undefined when it is empty or (for dropdowns) not one of the page's options. */
export function validAnswer(q: NewQuestion, raw: string): string | undefined {
  const value = raw.trim();
  if (!value) return undefined;
  if (q.kind === "choice") return q.options.includes(value) ? value : undefined;
  return value.slice(0, 4000);
}
