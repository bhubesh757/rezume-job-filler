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

// ---------- opening an application from a job posting ----------

export type ApplyEntryKind = "open" | "risky" | "other";

// Controls that send something, share a profile with another site, or apply in one step are never pressed.
const APPLY_RISKY = /\b(submit|send|finish|confirm|complete)\b|\b(one|1)[ -]?click\b|\b(quick|instant|express) apply\b|\bapply (with|using|via) (linkedin|indeed|google|seek|xing|glassdoor|facebook|github|(my |your )?(saved |last )?(profile|resume|cv))\b|\bapply with (your )?last application\b/;
// Only these exact labels open an application. Matching is on the whole label, so "Apply filters" is "other".
const APPLY_OPEN = /^(apply|apply now|apply manually|manually apply|apply without (a )?(resume|cv)|apply here|apply today|apply online|easy apply|apply for (this|the) (job|role|position|opening|vacancy)( online| now| here)?|apply to (this|the) (job|role|position|opening)( online| now)?|apply online now|apply for job|apply on (the )?company (site|website)|start (my |your |an )?application|begin (my |your |an )?application|start applying|i(m| am) interested|go to (the )?application( form)?|continue to (the )?application)$/;

const MANUAL = /^(apply manually|manually apply|apply without (a )?(resume|cv))$/;
const norm = (text: string) => (text ?? "").normalize("NFKC").toLocaleLowerCase().replace(/[’']/g, "").replace(/[→›»>↗➔]+/g, " ").replace(/[.!:]+$/g, "").replace(/\s+/g, " ").trim();

/** Classifies a control's label for "open the application form". Whole-label match only. */
export function classifyApplyEntry(text: string): ApplyEntryKind {
  const t = norm(text);
  if (!t || t.length > 50) return "other";
  if (APPLY_RISKY.test(t)) return "risky";
  return APPLY_OPEN.test(t) ? "open" : "other";
}

export interface ApplyControl {
  text: string;
  /** Absolute http(s) URL the control navigates to; undefined for buttons and in-page (#) links. */
  href?: string;
  /** True for a submit control of a form that has visible inputs: pressing it would send that form. */
  submitsForm: boolean;
}

export type ApplyPick = { ok: true; index: number } | { ok: false; reason: string };

/**
 * Picks the one control to press to open an application, or refuses. Never picks a risky label or a control
 * that would submit a form; refuses when the "open" controls lead to more than one different page.
 */
export function pickApplyEntry(controls: ApplyControl[]): ApplyPick {
  const open = controls.map((c, index) => ({ c, index })).filter(({ c }) => classifyApplyEntry(c.text) === "open" && !c.submitsForm);
  if (!open.length) {
    const risky = controls.find((c) => classifyApplyEntry(c.text) === "risky");
    return { ok: false, reason: risky
      ? `The only way to apply here is “${risky.text.trim().slice(0, 40)}”, which may send your details straight away. Press it yourself if you want to.`
      : "No Apply button was found on this page. Open the application yourself; I’ll scan it once it appears." };
  }
  // A chooser (Workday: "Autofill with Resume / Apply Manually / Use My Last Application") opens the form by hand.
  const manual = open.filter(({ c }) => MANUAL.test(norm(c.text)));
  if (manual.length) return { ok: true, index: manual[0].index };
  const targets = new Set(open.map(({ c }) => c.href).filter((h): h is string => Boolean(h)).map((h) => h.replace(/#.*$/, "")));
  if (targets.size > 1) return { ok: false, reason: "This page has Apply buttons that lead to different places. Pick the right one yourself." };
  return { ok: true, index: open[0].index };
}
