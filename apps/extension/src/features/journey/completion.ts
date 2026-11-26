// Completion card (#13) helpers: what was done, what's left elsewhere. Pure.
import type { AnswerSource } from "../autofill/contracts";
import type { ApplicationRecord } from "../application/tracker";
import type { StoredResumeFile } from "../library/types";

/** Same calendar day in the user's local time. */
export function sameLocalDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** Applications sent today (local day), by any method. */
export function appliedToday(list: ApplicationRecord[], now = new Date()): number {
  return list.filter((a) => {
    if (a.status !== "submitted" || !a.submittedAt) return false;
    const at = new Date(a.submittedAt);
    return !Number.isNaN(at.getTime()) && sameLocalDay(at, now);
  }).length;
}

/** "1 applied today", "3 applied today". */
export function appliedTodayText(n: number): string { return `${n} applied today`; }

const key = (url: string) => { try { const u = new URL(url); return `${u.hostname}${u.pathname}`.replace(/\/+$/, "").toLowerCase(); } catch { return url.toLowerCase(); } };

/** In-progress applications other than this one, most recently touched first. */
export function stillOpen(list: ApplicationRecord[], currentUrl = "", limit = 5): ApplicationRecord[] {
  const current = currentUrl ? key(currentUrl) : "";
  return list
    .filter((a) => a.status === "in_progress" && (!current || key(a.url) !== current))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, Math.max(0, limit));
}

export interface RecapEntry { fieldId: string; label: string; value: string; source: AnswerSource; reason: string }
export interface RecapItem { fieldId: string; question: string; value: string; source: AnswerSource; /** Saved answer to open with Edit, when the value came from one. */ answerQuestion?: string }

/** The saved-answer question a filled value came from ("Saved answer to “X”" → "X"). */
export function savedAnswerQuestion(reason: string): string | undefined {
  const m = /^Saved answer to “(.+)”$/.exec(reason.trim());
  return m ? m[1] : undefined;
}

/** Answer recap: newest value per field, with the saved answer to edit when there is one. */
export function answerRecap(entries: RecapEntry[], max = 12): RecapItem[] {
  const byField = new Map<string, RecapEntry>();
  for (const e of entries) byField.set(e.fieldId, e);
  return [...byField.values()].slice(0, Math.max(0, max)).map((e) => {
    const answerQuestion = e.source === "answer" ? savedAnswerQuestion(e.reason) : undefined;
    return { fieldId: e.fieldId, question: e.label, value: e.value, source: e.source, ...(answerQuestion ? { answerQuestion } : {}) };
  });
}

export interface CompletionStats {
  filled: number;
  saved: number;
  resumeName?: string;
  appliedToday: number;
  stillOpen: ApplicationRecord[];
  headline: string;
}

export function completionStats(input: {
  filled: number; saved: number; resumeName?: string; applications: ApplicationRecord[]; currentUrl?: string; method?: "site" | "manual" | "autopilot"; now?: Date;
}): CompletionStats {
  const now = input.now ?? new Date();
  const today = appliedToday(input.applications, now);
  const headline = input.method === "manual" ? "Logged as sent" : input.method === "autopilot" ? "Sent by Autopilot" : "Application sent";
  return {
    filled: Math.max(0, input.filled), saved: Math.max(0, input.saved), ...(input.resumeName ? { resumeName: input.resumeName } : {}),
    appliedToday: today, stillOpen: stillOpen(input.applications, input.currentUrl), headline,
  };
}

/** "12 answers filled", "1 answer saved". */
export function plural(n: number, one: string, many = `${one}s`): string { return `${n} ${n === 1 ? one : many}`; }

// ---------- résumé download (#11) ----------

const EXT: Record<string, string> = {
  "application/pdf": "PDF",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "DOCX",
  "text/plain": "TXT",
};

/** What "Download" gives for the exact file that was attached: the stored bytes, labelled by type. */
export function resumeDownload(file: Pick<StoredResumeFile, "fileName" | "mimeType">): { label: string; fileName: string; isPdf: boolean } {
  const kind = EXT[file.mimeType] ?? (/\.([a-z0-9]{2,5})$/i.exec(file.fileName)?.[1]?.toUpperCase() ?? "file");
  return { label: `Download ${kind}`, fileName: file.fileName || `resume.${kind.toLowerCase()}`, isPdf: kind === "PDF" };
}

/** Bytes from the stored base64 (no data: prefix). */
export function decodeBase64(data: string): Uint8Array {
  const binary = atob(data);
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

/** Celebration only when the user allows motion. */
export function shouldCelebrate(reducedMotion: boolean, method?: string): boolean { return !reducedMotion && method !== undefined; }
