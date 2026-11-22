// Autopilot settings and run history: normalisation (pure) plus thin chrome.storage helpers for the panel.
import { AUTOPILOT_RUNS_KEY, AUTOPILOT_SETTINGS_KEY, DEFAULT_AUTOPILOT_SETTINGS, type AutopilotRun, type AutopilotSettings, type AutopilotMode } from "./contracts";

/** Live runs (one per tab), in chrome.storage.session so they survive a service-worker restart but not a browser restart. */
export const AUTOPILOT_LIVE_KEY = "rezume.autopilot.live.v1";
export const HISTORY_CAP = 40;
export const EVENTS_CAP = 200;

const MODES: AutopilotMode[] = ["off", "assist", "autopilot"];
const clampInt = (v: unknown, min: number, max: number, fallback: number) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};
const hosts = (v: unknown, fallback: string[]) =>
  Array.isArray(v) ? [...new Set(v.filter((h): h is string => typeof h === "string").map((h) => h.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "")).filter(Boolean))].slice(0, 100) : fallback;

/** Any stored value → complete, in-range settings (unknown keys dropped, missing ones defaulted). */
export function normalizeSettings(value: unknown): AutopilotSettings {
  const d = DEFAULT_AUTOPILOT_SETTINGS;
  const v = (value && typeof value === "object" ? value : {}) as Partial<AutopilotSettings>;
  const c = (v.consents && typeof v.consents === "object" ? v.consents : {}) as Partial<AutopilotSettings["consents"]>;
  return {
    mode: MODES.includes(v.mode as AutopilotMode) ? v.mode as AutopilotMode : d.mode,
    allowAiDrafts: v.allowAiDrafts === true,
    consents: {
      truthfulness: c.truthfulness === true, dataProcessing: c.dataProcessing === true,
      demographicProcessing: c.demographicProcessing === true, marketing: c.marketing === true,
    },
    eeoFallback: v.eeoFallback === "pause" ? "pause" : "decline",
    dailyCap: clampInt(v.dailyCap, 0, 200, d.dailyCap),
    minGapSeconds: clampInt(v.minGapSeconds, 0, 3600, d.minGapSeconds),
    blockedHosts: hosts(v.blockedHosts, [...d.blockedHosts]),
    submitAllowlist: hosts(v.submitAllowlist, []),
    maxSteps: clampInt(v.maxSteps, 1, 40, d.maxSteps),
  };
}

/** Newest first, one entry per run id, capped; each run's log capped too. */
export function upsertHistory(list: AutopilotRun[], run: AutopilotRun, cap = HISTORY_CAP): AutopilotRun[] {
  const slim = { ...run, events: run.events.slice(-EVENTS_CAP) };
  return [slim, ...list.filter((r) => r && r.id !== run.id)].slice(0, cap);
}

export function asRuns(value: unknown): AutopilotRun[] {
  return Array.isArray(value) ? value.filter((r): r is AutopilotRun => Boolean(r) && typeof r === "object" && typeof (r as AutopilotRun).id === "string") : [];
}

type Area = { get(key: string): Promise<Record<string, unknown>>; set(items: Record<string, unknown>): Promise<void> };
const local = (): Area | undefined => (globalThis as typeof globalThis & { chrome?: { storage?: { local?: Area } } }).chrome?.storage?.local;

export async function loadAutopilotSettings(): Promise<AutopilotSettings> {
  try {
    const area = local();
    if (area) return normalizeSettings((await area.get(AUTOPILOT_SETTINGS_KEY))[AUTOPILOT_SETTINGS_KEY]);
    const raw = globalThis.localStorage?.getItem(AUTOPILOT_SETTINGS_KEY);
    return normalizeSettings(raw ? JSON.parse(raw) : undefined);
  } catch { return normalizeSettings(undefined); }
}

export async function saveAutopilotSettings(settings: AutopilotSettings): Promise<void> {
  const clean = normalizeSettings(settings);
  const area = local();
  if (area) { await area.set({ [AUTOPILOT_SETTINGS_KEY]: clean }); return; }
  globalThis.localStorage?.setItem(AUTOPILOT_SETTINGS_KEY, JSON.stringify(clean));
}

export async function loadRunHistory(): Promise<AutopilotRun[]> {
  try {
    const area = local();
    return area ? asRuns((await area.get(AUTOPILOT_RUNS_KEY))[AUTOPILOT_RUNS_KEY]) : [];
  } catch { return []; }
}

/** Start of the local day containing `ms`. */
export function dayStart(ms: number): number { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); }
