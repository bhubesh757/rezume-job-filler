// Judges what happened after the engine pressed Submit (RJF_SUBMIT_PAGE). Pure: the page engine takes a snapshot
// before the press and one every few hundred ms after it; this compares them.
import type { SubmitOutcome } from "../features/bot/contracts";
import { looksConfirmed } from "./moment";

export interface PageSnapshot {
  url: string;
  /** Visible text (squashed; the first ~20k characters). */
  text: string;
  headings: string[];
  errors: string[];
  captcha: boolean;
  /** Keys of the visible fill-in controls (stable per element during one page life). */
  fieldKeys: string[];
  /** The page's single submit control label, if any. */
  submitLabel?: string;
  step?: { index: number; total?: number };
  /** True when the document is unloading (a full navigation started). */
  unloading?: boolean;
}

export type Verdict = { outcome: Exclude<SubmitOutcome, "refused">; detail: string } | undefined;

/**
 * Returns a verdict once the page clearly answered the press, else undefined (keep watching). With `final`
 * (the watch window ended) it always returns one: navigated_unconfirmed or no_change.
 */
export function judgeSubmit(before: PageSnapshot, now: PageSnapshot, elapsedMs: number, final = false): Verdict {
  const urlChanged = stripHash(before.url) !== stripHash(now.url);
  if (now.captcha && !before.captcha) return { outcome: "captcha", detail: "a robot check appeared after the press" };
  const confirmed = looksConfirmed(now.url, `${now.headings.join(" ")} ${now.text}`);
  const wasConfirmed = looksConfirmed(before.url, `${before.headings.join(" ")} ${before.text}`);
  if (confirmed && (!wasConfirmed || urlChanged)) return { outcome: "confirmed", detail: confirmed };
  const newErrors = now.errors.filter((e) => !before.errors.includes(e));
  // Give client-side validation a moment to render, but report it as soon as it shows.
  if (newErrors.length && elapsedMs >= 300 && !urlChanged) return { outcome: "validation_error", detail: newErrors[0] };
  const beforeKeys = new Set(before.fieldKeys);
  const kept = now.fieldKeys.filter((k) => beforeKeys.has(k)).length;
  const fresh = now.fieldKeys.length - kept;
  const stepMoved = Boolean(now.step && before.step && now.step.index > before.step.index);
  const replaced = before.fieldKeys.length > 0 ? kept / before.fieldKeys.length <= 0.5 : false;
  if (!confirmed && (stepMoved || (replaced && fresh >= 1) || (urlChanged && fresh >= 2))) {
    return { outcome: "step_advanced", detail: stepMoved ? `step ${before.step!.index} → ${now.step!.index}` : `${fresh} new field(s)` };
  }
  if (now.captcha && before.captcha && elapsedMs > 4000) return { outcome: "captcha", detail: "a robot check is still showing" };
  if (!final) return undefined;
  if (newErrors.length) return { outcome: "validation_error", detail: newErrors[0] };
  if (urlChanged || now.unloading) return { outcome: "navigated_unconfirmed", detail: "the page changed but shows no confirmation" };
  if (now.fieldKeys.length === 0 && before.fieldKeys.length > 0) return { outcome: "navigated_unconfirmed", detail: "the form disappeared but no confirmation showed" };
  return { outcome: "no_change", detail: "the page didn't respond to the press" };
}

function stripHash(url: string): string { return url.replace(/#.*$/, ""); }
