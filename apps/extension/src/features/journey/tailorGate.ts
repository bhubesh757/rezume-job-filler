// Tailor gate (#3): does the résumé already cover this job, or is a tailored copy worth making? Pure.
import { TAILOR_THRESHOLD, type TailorDecision } from "./contracts";

/** Any skill-fit result: local jobFit() or the LLM job skills (Agent C) reduced to matched / missing names. */
export interface FitLike { matched: string[]; missing: string[]; total?: number }

/** Share of the job's skills the résumé shows (0..1); undefined when the job names none. */
export function coverage(fit: FitLike | undefined): number | undefined {
  if (!fit) return undefined;
  const total = fit.total ?? fit.matched.length + fit.missing.length;
  if (!total) return undefined;
  return Math.min(1, Math.max(0, fit.matched.length / total));
}

/** Tailor only when the résumé covers less than `threshold` of the skills the job names. */
export function tailorDecision(fit: FitLike | undefined, threshold = TAILOR_THRESHOLD): TailorDecision {
  const share = coverage(fit);
  if (share === undefined) return { tailor: false, reason: "no_description" };
  const limit = Number.isFinite(threshold) ? Math.min(1, Math.max(0, threshold)) : TAILOR_THRESHOLD;
  const missing = [...new Set((fit?.missing ?? []).map((s) => s.trim()).filter(Boolean))];
  // Nothing named that the résumé lacks: tailoring has nothing to add.
  if (share >= limit || !missing.length) return { tailor: false, reason: "fits" };
  return { tailor: true, reason: "gaps", missing };
}

export interface TailorGateCopy { headline: string; detail: string; primary: string; secondary?: string }

/** Panel copy for the gate. Our own wording. */
export function tailorGateCopy(decision: TailorDecision): TailorGateCopy {
  if (!decision.tailor && decision.reason === "fits") {
    return { headline: "Your résumé already covers this job", detail: "No tailoring needed. Your current résumé goes in.", primary: "Continue" };
  }
  if (!decision.tailor) {
    return { headline: "Not enough job detail to compare", detail: "Your current résumé goes in. You can still tailor a copy from Home.", primary: "Continue" };
  }
  const n = decision.missing.length;
  const shown = decision.missing.slice(0, 5).join(", ");
  return {
    headline: `${n} gap${n === 1 ? "" : "s"} — tailor a copy?`,
    detail: n ? `This job names ${shown}${n > 5 ? "…" : ""}. Add them only if they are true.` : "The job names skills your résumé does not show.",
    primary: "Tailor a copy",
    secondary: "Use my résumé as is",
  };
}
