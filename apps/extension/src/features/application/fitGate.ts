// Tailor gate (#3): should we suggest tailoring the résumé for this job? Pure.
// Same signature as features/journey/tailorGate.ts (side panel); the integrator keeps one of the two.
import { TAILOR_THRESHOLD, type TailorDecision } from "../journey/contracts";
import type { JobFit } from "./jobFit";

/**
 * No description (nothing recognised) → no tailoring. Otherwise the share of asked skills the profile covers decides:
 * at or above `threshold` (default 0.6) the résumé already fits; below it, tailoring is suggested with the gaps.
 */
export function tailorDecision(fit: Pick<JobFit, "matched" | "missing" | "total">, threshold: number = TAILOR_THRESHOLD): TailorDecision {
  const total = fit?.total ?? 0;
  if (!total || (!fit.matched?.length && !fit.missing?.length)) return { tailor: false, reason: "no_description" };
  const limit = Number.isFinite(threshold) ? Math.min(1, Math.max(0, threshold)) : TAILOR_THRESHOLD;
  const ratio = fit.matched.length / total;
  if (ratio >= limit || !fit.missing.length) return { tailor: false, reason: "fits" };
  return { tailor: true, reason: "gaps", missing: [...fit.missing] };
}
