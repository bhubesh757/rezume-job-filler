// Saved application answers and autofill settings. Stored only in this browser's extension storage.
import { questionSimilarity, type SavedAnswer } from "./chrome-api";
import { DEFAULT_AUTO_CONTINUE, type AutofillSettingsV08 } from "./contracts";

export const ANSWERS_KEY = "rezume.answers.v1";
export const AUTOFILL_SETTINGS_KEY = "rezume.autofill.settings.v1";

export interface AutofillSettings extends AutofillSettingsV08 {
  /** Badge the toolbar icon when the open page looks like an application form (checked locally). */
  autoDetect: boolean;
  /** Ask the configured API (question text only, never your values) about fields the rules could not match. */
  useAi: boolean;
  /** On a job posting, press its Apply button to open the form, then scan it (needs autoDetect). Never submits. */
  autoOpenApply: boolean;
}
export const DEFAULT_SETTINGS: AutofillSettings = { autoDetect: true, useAi: true, autoContinue: DEFAULT_AUTO_CONTINUE, autoOpenApply: true };

type StorageArea = { get(key: string): Promise<Record<string, unknown>>; set(items: Record<string, unknown>): Promise<void> };
function area(): StorageArea | undefined {
  return (globalThis as typeof globalThis & { chrome?: { storage?: { local?: StorageArea } } }).chrome?.storage?.local;
}

async function read<T>(key: string, fallback: T): Promise<T> {
  try {
    const local = area();
    if (local) return ((await local.get(key))[key] as T | undefined) ?? fallback;
    const raw = globalThis.localStorage?.getItem(key);
    return raw ? JSON.parse(raw) as T : fallback;
  } catch { return fallback; }
}

async function write(key: string, value: unknown): Promise<void> {
  const local = area();
  if (local) { await local.set({ [key]: value }); return; }
  globalThis.localStorage?.setItem(key, JSON.stringify(value));
}

export const loadAnswers = () => read<SavedAnswer[]>(ANSWERS_KEY, []);
export const saveAnswers = (answers: SavedAnswer[]) => write(ANSWERS_KEY, answers);
export const loadSettings = async () => ({ ...DEFAULT_SETTINGS, ...(await read<Partial<AutofillSettings>>(AUTOFILL_SETTINGS_KEY, {})) });
export const saveSettings = (settings: AutofillSettings) => write(AUTOFILL_SETTINGS_KEY, settings);

/** Adds or updates answers. A near-identical question (similarity ≥ 0.85) is updated instead of duplicated. */
export function upsertAnswers(existing: SavedAnswer[], incoming: Array<{ question: string; answer: string }>, now = new Date().toISOString()): SavedAnswer[] {
  const next = [...existing];
  for (const item of incoming) {
    const question = item.question.replace(/\s*\*\s*$/, "").trim().slice(0, 200);
    const answer = item.answer.trim().slice(0, 4000);
    if (!question || !answer) continue;
    const index = next.findIndex((a) => questionSimilarity(a.question, question) >= 0.85);
    if (index >= 0) next[index] = { ...next[index], question, answer, updatedAt: now };
    else next.push({ id: crypto.randomUUID(), question, answer, updatedAt: now, uses: 0 });
  }
  return next;
}
