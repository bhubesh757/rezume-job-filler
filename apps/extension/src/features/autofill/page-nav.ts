// Classifies a page control as Next/Continue, Submit-like, or other, from its visible text / accessible name.
// Pure; used only by the page engine (content.ts) — the panel must not import it, or content.js would lose
// its self-contained bundle. Submit wins whenever both appear ("Continue to submit" → "submit").
import type { NavKind } from "./contracts";

const SUBMIT = /\b(submit|submission|apply|send|finish|finali[sz]e|complete|confirm|sign (and|&) (submit|send)|place order|pay|purchase|checkout|done|register|enrol|enroll)\b/;
const NEXT = /\b(next|continue|proceed)\b|\bsave (and|&) (next|continue|proceed)\b|\bnext step\b|^\s*(review|review (my |your )?(application|answers|details))\s*$/;

export function classifyNavButton(text: string): NavKind {
  const t = (text ?? "").normalize("NFKC").toLocaleLowerCase().replace(/[’']/g, "").replace(/\s+/g, " ").trim();
  if (!t || t.length > 60) return "other";
  if (SUBMIT.test(t)) return "submit";
  if (NEXT.test(t)) return "next";
  return "other";
}
