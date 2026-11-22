import type { ResumeProfile } from "@rezume/contracts";
import { LIBRARY_STORAGE_KEY } from "../library/types";

const STORAGE_KEY = "rezume.profile.v1";
const TAILORED_KEY = "rezume.tailored.v1";

/** Every key this extension writes to browser storage. Add new keys here so "Delete my data" covers them. */
// "rezume.connection.v1" holds the API address and access token (features/connection/apiConfig.ts).
// "rezume.answers.v1" / "rezume.autofill.settings.v1": saved application answers and autofill settings (features/autofill/answers.ts).
// LIBRARY_STORAGE_KEY ("rezume.library.v1"): uploaded résumé files and every saved version (features/library/persist.ts).
// "rezume.autopilot.settings.v1" / "rezume.autopilot.runs.v1": Autopilot settings and run history (features/bot); the live
// run per tab ("rezume.autopilot.live.v1") is in chrome.storage.session and is cleared too.
export const ALL_STORAGE_KEYS: readonly string[] = [STORAGE_KEY, TAILORED_KEY, "rezume.connection.v1", "rezume.answers.v1", "rezume.autofill.settings.v1", LIBRARY_STORAGE_KEY, "rezume.applications.v1", "rezume.autopilot.settings.v1", "rezume.autopilot.runs.v1"];
const SESSION_KEYS = ["rezume.autopilot.live.v1"];

/** Keys left out of backups: the API connection holds the access token, which must never be written to a file. */
export const BACKUP_EXCLUDED_KEYS: readonly string[] = ["rezume.connection.v1"];

export interface LocalBackup { app: "rezume-job-filler"; format: 1; exportedAt: string; data: Record<string, unknown> }

/** Everything this extension stores in this browser, except secrets, as one JSON-serialisable object. */
export async function exportLocalData(now = new Date()): Promise<LocalBackup> {
  const keys = ALL_STORAGE_KEYS.filter((key) => !BACKUP_EXCLUDED_KEYS.includes(key));
  const data: Record<string, unknown> = {};
  if (typeof chrome !== "undefined" && chrome.storage?.local) {
    const stored = await chrome.storage.local.get([...keys]);
    for (const key of keys) if (stored[key] !== undefined) data[key] = stored[key];
  } else if (typeof localStorage !== "undefined") {
    for (const key of keys) {
      const raw = localStorage.getItem(key);
      if (raw === null) continue;
      try { data[key] = JSON.parse(raw); } catch { data[key] = raw; }
    }
  }
  return { app: "rezume-job-filler", format: 1, exportedAt: now.toISOString(), data };
}

/** Removes all locally stored extension data. Resolves true when nothing could be left behind. */
export async function deleteAllLocalData(): Promise<boolean> {
  let ok = true;
  try {
    if (typeof chrome !== "undefined" && chrome.storage?.local) await chrome.storage.local.remove([...ALL_STORAGE_KEYS]);
  } catch { ok = false; }
  try {
    if (typeof chrome !== "undefined" && chrome.storage?.session) await chrome.storage.session.remove(SESSION_KEYS);
  } catch { /* session storage unavailable: nothing to clear */ }
  try {
    if (typeof localStorage !== "undefined") for (const key of ALL_STORAGE_KEYS) localStorage.removeItem(key);
  } catch { /* localStorage may be unavailable in extension contexts. */ }
  return ok;
}

export interface SavedTailoredResume {
  id: string;
  createdAt: string;
  updatedAt: string;
  sourceProfileId: string;
  jobTitle: string;
  jobDescription: string;
  profile: ResumeProfile;
}

export async function loadTailoredResume(): Promise<SavedTailoredResume | undefined> {
  try {
    if (typeof chrome !== "undefined" && chrome.storage?.local) {
      const stored = await chrome.storage.local.get(TAILORED_KEY);
      return stored[TAILORED_KEY] as SavedTailoredResume | undefined;
    }
    const raw = localStorage.getItem(TAILORED_KEY);
    return raw ? JSON.parse(raw) as SavedTailoredResume : undefined;
  } catch { return undefined; }
}

export async function saveTailoredResume(version: SavedTailoredResume | undefined): Promise<void> {
  try {
    if (typeof chrome !== "undefined" && chrome.storage?.local) {
      if (version) await chrome.storage.local.set({ [TAILORED_KEY]: version });
      else await chrome.storage.local.remove(TAILORED_KEY);
      return;
    }
    if (version) localStorage.setItem(TAILORED_KEY, JSON.stringify(version));
    else localStorage.removeItem(TAILORED_KEY);
  } catch { /* Local drafts remain usable if browser storage is unavailable. */ }
}

export async function loadProfile(): Promise<ResumeProfile | undefined> {
  try {
    if (typeof chrome !== "undefined" && chrome.storage?.local) {
      const stored = await chrome.storage.local.get(STORAGE_KEY);
      return stored[STORAGE_KEY] as ResumeProfile | undefined;
    }
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as ResumeProfile) : undefined;
  } catch {
    return undefined;
  }
}

export async function saveProfile(profile: ResumeProfile): Promise<void> {
  try {
    if (typeof chrome !== "undefined" && chrome.storage?.local) {
      await chrome.storage.local.set({ [STORAGE_KEY]: profile });
      return;
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(profile));
  } catch {
    // The editor remains usable if storage is disabled; no resume content is logged.
  }
}

export function createEmptyProfile(): ResumeProfile {
  return {
    schemaVersion: 1,
    id: crypto.randomUUID(),
    updatedAt: new Date().toISOString(),
    contact: { fullName: "", links: [] },
    headline: "",
    skills: [],
    experience: [],
    education: [],
    certifications: [],
    projects: [],
    customSections: [],
  };
}

export function createSampleProfile(): ResumeProfile {
  const summaryId = crypto.randomUUID();
  return {
    schemaVersion: 1,
    id: crypto.randomUUID(),
    updatedAt: new Date().toISOString(),
    contact: {
      fullName: "Riley Chen",
      email: "riley.chen@example.test",
      phone: "+1 555 010 2020",
      location: "Portland, OR",
      website: "https://rileychen.example.test",
      links: [{ label: "GitHub", url: "https://github.com/example" }],
    },
    headline: "Product-minded software engineer",
    summary: {
      id: summaryId,
      text: "Software engineer focused on reliable web applications and clear user experiences.",
      sourceType: "user",
      sourceLabel: "Synthetic sample profile",
      confidence: "high",
      sourceFactIds: [summaryId],
    },
    skills: ["TypeScript", "React", "Node.js", "Accessibility"].map((name) => ({
      id: crypto.randomUUID(), name, sourceType: "user" as const, confidence: "high" as const,
      sourceLabel: "Synthetic sample profile",
    })),
    experience: [{
      id: crypto.randomUUID(), title: "Software Engineer", employer: "Northstar Studio (sample)",
      location: "Portland, OR", startDate: "2023-04", endDate: "2025-02", bullets: [{
        id: crypto.randomUUID(), text: "Built reusable interface components for an internal planning tool.",
        sourceType: "user", sourceLabel: "Synthetic sample profile", confidence: "high", sourceFactIds: [],
      }],
    }],
    education: [{ id: crypto.randomUUID(), institution: "Cedar Valley University (sample)", degree: "B.S.", field: "Computer Science", endDate: "2022" }],
    certifications: [], projects: [], customSections: [],
  };
}
