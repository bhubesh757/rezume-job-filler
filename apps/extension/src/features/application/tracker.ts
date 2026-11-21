// Applications this browser has worked on: started when you fill a form, marked sent when the site confirms
// after YOU submit it. Stored locally only.
export type ApplicationStatus = "in_progress" | "submitted";

export interface ApplicationRecord {
  id: string;
  url: string;
  title: string;
  company: string;
  status: ApplicationStatus;
  startedAt: string;
  updatedAt: string;
  submittedAt?: string;
  resumeVersionId?: string;
  resumeName?: string;
  filledCount: number;
}

export const APPLICATIONS_KEY = "rezume.applications.v1";

/** Same posting regardless of query strings/fragments, so refreshing a page doesn't create a new entry. */
export function postingKey(url: string): string {
  try { const u = new URL(url); return `${u.hostname}${u.pathname}`.replace(/\/+$/, "").toLowerCase(); } catch { return url.toLowerCase(); }
}

export function upsertApplication(list: ApplicationRecord[], input: { url: string; title: string; company: string; resumeVersionId?: string; resumeName?: string; filledCount?: number }, now = new Date()): ApplicationRecord[] {
  const key = postingKey(input.url);
  const at = now.toISOString();
  const existing = list.find((a) => postingKey(a.url) === key);
  if (existing) {
    return list.map((a) => (a === existing ? {
      ...a, title: input.title || a.title, company: input.company || a.company, updatedAt: at,
      resumeVersionId: input.resumeVersionId ?? a.resumeVersionId, resumeName: input.resumeName ?? a.resumeName,
      filledCount: Math.max(a.filledCount, input.filledCount ?? 0),
    } : a));
  }
  return [{
    id: crypto.randomUUID(), url: input.url, title: input.title, company: input.company, status: "in_progress",
    startedAt: at, updatedAt: at, resumeVersionId: input.resumeVersionId, resumeName: input.resumeName, filledCount: input.filledCount ?? 0,
  }, ...list];
}

export function markSubmitted(list: ApplicationRecord[], url: string, now = new Date()): ApplicationRecord[] {
  const key = postingKey(url);
  const at = now.toISOString();
  return list.map((a) => (postingKey(a.url) === key && a.status !== "submitted" ? { ...a, status: "submitted", submittedAt: at, updatedAt: at } : a));
}

export function removeApplication(list: ApplicationRecord[], id: string): ApplicationRecord[] {
  return list.filter((a) => a.id !== id);
}

export async function loadApplications(): Promise<ApplicationRecord[]> {
  try {
    if (typeof chrome !== "undefined" && chrome.storage?.local) {
      const stored = await chrome.storage.local.get(APPLICATIONS_KEY);
      return Array.isArray(stored[APPLICATIONS_KEY]) ? stored[APPLICATIONS_KEY] as ApplicationRecord[] : [];
    }
    const raw = localStorage.getItem(APPLICATIONS_KEY);
    return raw ? JSON.parse(raw) as ApplicationRecord[] : [];
  } catch { return []; }
}

export async function saveApplications(list: ApplicationRecord[]): Promise<void> {
  try {
    if (typeof chrome !== "undefined" && chrome.storage?.local) { await chrome.storage.local.set({ [APPLICATIONS_KEY]: list }); return; }
    localStorage.setItem(APPLICATIONS_KEY, JSON.stringify(list));
  } catch { /* tracking is a convenience; filling still works */ }
}
