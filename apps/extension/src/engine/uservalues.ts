// Page engine — which field values are the user's own answers (pure: no DOM). Used by RJF_USER_VALUES (#9).
// A value counts when the user typed or chose it in a field the extension did not fill (and it differs from what
// the page showed when the field was first seen), or changed a field after the extension filled it. Anything the
// engine treats as sensitive is never reported: secrets and codes, IDs, payment, demographics, legal and consent.
import type { UserValue } from "../features/journey/contracts";
import { excluded } from "./sensitive";

export interface UserValueInput {
  fieldId: string;
  question: string;
  label?: string;
  /** Engine field kind: text, textarea, select, radio, checkbox, combobox. */
  kind: string;
  inputType?: string;
  autocomplete?: string;
  name?: string;
  /** Autopilot safety class from the scan (absent in a plain scan, which never lists sensitive questions). */
  qclass?: string;
  /** Several tick boxes with one name (a multi-choice question) rather than one statement to tick. */
  multi?: boolean;
  /** What the field showed when the engine first saw it. */
  initial?: string;
  /** What the extension put there (only for fields it filled). */
  filled?: string;
  current: string;
}

export type UserValueVerdict = { value: UserValue } | { skip: "empty" | "sensitive" | "statement" | "unchanged" | "ours" | "no question" };

const norm = (s: string | undefined) => (s ?? "").normalize("NFKC").toLocaleLowerCase().replace(/\s+/g, " ").trim();
const SECRET_AUTOCOMPLETE = /^(cc-|one-time-code|current-password|new-password|bday)|\b(cc-[a-z-]+|one-time-code|current-password|new-password|bday(-day|-month|-year)?)\b/i;
const SECRET_TYPES = new Set(["password", "hidden", "file"]);

export function userValueVerdict(f: UserValueInput): UserValueVerdict {
  const current = (f.current ?? "").trim();
  if (!current) return { skip: "empty" };
  const type = (f.inputType ?? "").toLowerCase();
  if (SECRET_TYPES.has(type) || SECRET_AUTOCOMPLETE.test(f.autocomplete ?? "")) return { skip: "sensitive" };
  if (f.qclass && f.qclass !== "normal") return { skip: "sensitive" };
  if (excluded(`${f.question} ${f.label ?? ""} ${f.name ?? ""}`)) return { skip: "sensitive" };
  // A single tick box is a statement (terms, opt-ins), not an answer worth remembering.
  if (f.kind === "checkbox" && !f.multi) return { skip: "statement" };
  if (f.filled !== undefined) { if (norm(current) === norm(f.filled)) return { skip: "ours" }; }
  else if (norm(current) === norm(f.initial)) return { skip: "unchanged" };
  const question = (f.question || (f.label ?? "").split(" · ")[0] || "").replace(/\s*\*\s*$/, "").trim();
  if (!question) return { skip: "no question" };
  const kind: UserValue["kind"] = f.kind === "text" || f.kind === "textarea" ? "text" : "choice";
  return { value: { fieldId: f.fieldId, question: question.slice(0, 200), value: current.slice(0, 2000), kind } };
}

export function userValues(fields: UserValueInput[]): UserValue[] {
  const out: UserValue[] = [];
  for (const f of fields) { const v = userValueVerdict(f); if ("value" in v) out.push(v.value); }
  return out;
}
