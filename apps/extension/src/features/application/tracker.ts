// Applications this browser has worked on: started when you fill a form, marked sent when the site confirms
// after YOU submit it. Stored locally only.
export type ApplicationStatus = "in_progress" | "submitted";
export type SubmitMethod = "site" | "manual" | "autopilot";

/** What happened after you applied. Set by you; never inferred. */
export type ApplicationOutcome = "heard_back" | "interviewing" | "offer" | "rejected" | "no_response";
export const OUTCOME_LABEL: Record<ApplicationOutcome, string> = {
  heard_back: "Heard back", interviewing: "Interviewing", offer: "Offer", rejected: "Not selected", no_response: "No response",
};
export const NOTES_MAX = 500;

export interface ApplicationRecord {
  id: string;
  url: string;
  title: string;
  company: string;
  status: ApplicationStatus;
  startedAt: string;
  updatedAt: string;
  submittedAt?: string;
  /** How it was sent: the site confirmed it, the user said so ("I sent it myself"), or Autopilot submitted it. */
  submitMethod?: SubmitMethod;
  resumeVersionId?: string;
  resumeName?: string;
  filledCount: number;
  /** Questions the last fill left for you to answer yourself. */
  leftForYou?: number;
  outcome?: ApplicationOutcome;
  outcomeAt?: string;
  notes?: string;
}

export const APPLICATIONS_KEY = "rezume.applications.v1";

/** Same posting regardless of query strings/fragments, so refreshing a page doesn't create a new entry. */
export function postingKey(url: string): string {
  try { const u = new URL(url); return `${u.hostname}${u.pathname}`.replace(/\/+$/, "").toLowerCase(); } catch { return url.toLowerCase(); }
}

export function upsertApplication(list: ApplicationRecord[], input: { url: string; title: string; company: string; resumeVersionId?: string; resumeName?: string; filledCount?: number; leftForYou?: number }, now = new Date()): ApplicationRecord[] {
  const key = postingKey(input.url);
  const at = now.toISOString();
  const existing = list.find((a) => postingKey(a.url) === key);
  if (existing) {
    return list.map((a) => (a === existing ? {
      ...a, title: input.title || a.title, company: input.company || a.company, updatedAt: at,
      resumeVersionId: input.resumeVersionId ?? a.resumeVersionId, resumeName: input.resumeName ?? a.resumeName,
      filledCount: Math.max(a.filledCount, input.filledCount ?? 0), leftForYou: input.leftForYou ?? a.leftForYou,
    } : a));
  }
  return [{
    id: crypto.randomUUID(), url: input.url, title: input.title, company: input.company, status: "in_progress",
    startedAt: at, updatedAt: at, resumeVersionId: input.resumeVersionId, resumeName: input.resumeName, filledCount: input.filledCount ?? 0,
    ...(input.leftForYou !== undefined ? { leftForYou: input.leftForYou } : {}),
  }, ...list];
}

export function markSubmitted(list: ApplicationRecord[], url: string, now = new Date(), method: SubmitMethod = "site"): ApplicationRecord[] {
  const key = postingKey(url);
  const at = now.toISOString();
  return list.map((a) => (postingKey(a.url) === key && a.status !== "submitted" ? { ...a, status: "submitted", submittedAt: at, updatedAt: at, submitMethod: method } : a));
}

/**
 * "I sent it myself" (#12): the user says they submitted this application. Creates the entry if the panel never
 * tracked it (e.g. they filled it by hand), then marks it sent with method "manual". An entry already sent is kept as is.
 */
export function submitManually(list: ApplicationRecord[], input: { url: string; title: string; company: string; resumeVersionId?: string; resumeName?: string; filledCount?: number }, now = new Date()): ApplicationRecord[] {
  if (!input.url) return list;
  const tracked = upsertApplication(list, input, now);
  return markSubmitted(tracked, input.url, now, "manual");
}

/** Records (or clears, with undefined) what happened after applying. Only sent applications can have an outcome. */
export function setOutcome(list: ApplicationRecord[], id: string, outcome: ApplicationOutcome | undefined, now = new Date()): ApplicationRecord[] {
  if (outcome !== undefined && !(outcome in OUTCOME_LABEL)) return list;
  const at = now.toISOString();
  return list.map((a) => {
    if (a.id !== id || a.status !== "submitted") return a;
    const { outcome: _o, outcomeAt: _t, ...rest } = a;
    return outcome ? { ...rest, outcome, outcomeAt: at, updatedAt: at } : { ...rest, updatedAt: at };
  });
}

/** Private notes for one application (trimmed, capped at NOTES_MAX characters; empty removes them). */
export function setNotes(list: ApplicationRecord[], id: string, notes: string, now = new Date()): ApplicationRecord[] {
  const clean = notes.replace(/\s+$/, "").slice(0, NOTES_MAX);
  return list.map((a) => {
    if (a.id !== id) return a;
    const { notes: _n, ...rest } = a;
    return clean.trim() ? { ...rest, notes: clean, updatedAt: now.toISOString() } : { ...rest, updatedAt: now.toISOString() };
  });
}

export interface ApplicationStats { total: number; inProgress: number; sent: number; awaiting: number; heardBack: number; interviewing: number; offers: number; rejected: number }

export function applicationStats(list: ApplicationRecord[]): ApplicationStats {
  const sent = list.filter((a) => a.status === "submitted");
  const count = (o: ApplicationOutcome) => sent.filter((a) => a.outcome === o).length;
  return {
    total: list.length, inProgress: list.length - sent.length, sent: sent.length,
    awaiting: sent.filter((a) => !a.outcome).length,
    heardBack: sent.filter((a) => a.outcome && a.outcome !== "no_response").length,
    interviewing: count("interviewing"), offers: count("offer"), rejected: count("rejected"),
  };
}

/** One spreadsheet cell. Quotes when needed and defuses formula injection (=, +, -, @, tab, CR at the start). */
export function csvCell(value: unknown): string {
  let text = value === undefined || value === null ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function applicationsToCsv(list: ApplicationRecord[]): string {
  const header = ["Role", "Company", "Link", "Status", "Outcome", "Started", "Sent", "Fields filled", "Left for you", "Résumé", "Notes"];
  const rows = list.map((a) => [
    a.title, a.company, a.url, a.status === "submitted" ? "Sent" : "In progress", a.outcome ? OUTCOME_LABEL[a.outcome] : "",
    a.startedAt.slice(0, 10), a.submittedAt?.slice(0, 10) ?? "", a.filledCount, a.leftForYou ?? "", a.resumeName ?? "", a.notes ?? "",
  ]);
  return [header, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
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
