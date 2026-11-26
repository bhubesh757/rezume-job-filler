// Job skills (#1): which skills a posting names. Local extraction always works offline; the API (an LLM, schema-checked
// and re-validated against the text) is optional. Results are cached per posting URL. Pure helpers: storage, network
// and time are injected, so this module has no chrome.* dependency.
import { extractSkills, validateSkills, MAX_JOB_SKILLS } from "@rezume/analysis/skills";
import type { JobSkill, JobSkills, JobSkillsRequest } from "../journey/contracts";

export { canonicalSkill, extractSkills, findSkillEntry, mentionsSkill, validateSkills, MAX_JOB_SKILLS, SKILL_ENTRIES } from "@rezume/analysis/skills";

export const JOB_SKILLS_CACHE_KEY = "rezume.jobSkills.v1";
export const JOB_SKILLS_CACHE_MAX = 100;
export const JOB_SKILLS_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** Same limits as the API route (POST /api/jobs/skills). */
export const MAX_JOB_TEXT_CHARS = 40_000;
export const MAX_JOB_TITLE_CHARS = 300;

/** Local extraction in the contract's shape (source "local"). */
export function localJobSkills(text: string, title?: string, now: Date = new Date()): JobSkills {
  return { skills: extractSkills((text ?? "").slice(0, MAX_JOB_TEXT_CHARS), { title: title?.slice(0, MAX_JOB_TITLE_CHARS) }), source: "local", cachedAt: now.toISOString() };
}

/** Structural check for a JobSkills value read from storage or an API answer. */
export function isJobSkills(value: unknown): value is JobSkills {
  if (!value || typeof value !== "object") return false;
  const v = value as Partial<JobSkills>;
  return (v.source === "llm" || v.source === "local") && typeof v.cachedAt === "string" && Array.isArray(v.skills)
    && v.skills.length <= MAX_JOB_SKILLS
    && v.skills.every((s: Partial<JobSkill>) => s && typeof s.name === "string" && typeof s.required === "boolean" && (s.aliases === undefined || (Array.isArray(s.aliases) && s.aliases.every((a) => typeof a === "string"))));
}

// ---------- per-URL cache ----------

const TRACKING = /^(?:utm_[a-z]+|gclid|fbclid|msclkid|mc_[a-z]+|ref|refid|trk|trackingid|src|source|lipi|origin|_hs[a-z]+)$/i;

/** Cache key for a posting URL: origin + path + meaningful query (tracking parameters and the #hash removed). */
export function jobCacheKey(url: string): string | undefined {
  let u: URL;
  try { u = new URL(url); } catch { return undefined; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return undefined;
  const params = [...u.searchParams.entries()].filter(([k]) => !TRACKING.test(k)).sort(([a], [b]) => a.localeCompare(b));
  const query = params.length ? `?${new URLSearchParams(params).toString()}` : "";
  return `${u.origin.toLowerCase()}${u.pathname.replace(/\/+$/, "") || "/"}${query}`;
}

export type JobSkillsCache = Record<string, JobSkills & { textHash?: string }>;
export interface CacheStorage { get(key: string): Promise<Record<string, unknown>>; set(items: Record<string, unknown>): Promise<void> }

/** Small, stable hash of the job text: a changed posting at the same URL is not served from the cache. */
export function textHash(text: string): string {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(36);
}

/** Pure: the cache with `skills` stored under `key`, keeping only the newest `max` entries. */
export function putCached(cache: JobSkillsCache, key: string, skills: JobSkills, hash?: string, max = JOB_SKILLS_CACHE_MAX): JobSkillsCache {
  const next: JobSkillsCache = { ...cache, [key]: hash ? { ...skills, textHash: hash } : { ...skills } };
  const keys = Object.keys(next).sort((a, b) => Date.parse(next[b].cachedAt) - Date.parse(next[a].cachedAt));
  for (const old of keys.slice(max)) delete next[old];
  return next;
}

/** Pure: a fresh cached entry for `key`, or undefined (missing, expired, malformed, or the text changed). */
export function getCached(cache: JobSkillsCache, key: string, now: Date, hash?: string, ttlMs = JOB_SKILLS_CACHE_TTL_MS): JobSkills | undefined {
  const entry = cache?.[key];
  if (!entry || !isJobSkills(entry)) return undefined;
  const age = now.getTime() - Date.parse(entry.cachedAt);
  if (!(age >= 0 && age <= ttlMs)) return undefined;
  if (hash && entry.textHash && entry.textHash !== hash) return undefined;
  const { textHash: _ignored, ...skills } = entry;
  return skills;
}

async function readCache(storage: CacheStorage): Promise<JobSkillsCache> {
  try {
    const raw = (await storage.get(JOB_SKILLS_CACHE_KEY))[JOB_SKILLS_CACHE_KEY];
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw as JobSkillsCache : {};
  } catch { return {}; }
}

export async function readCachedJobSkills(storage: CacheStorage, url: string, now: Date = new Date(), text?: string): Promise<JobSkills | undefined> {
  const key = jobCacheKey(url);
  return key ? getCached(await readCache(storage), key, now, text ? textHash(text) : undefined) : undefined;
}

export async function writeCachedJobSkills(storage: CacheStorage, url: string, skills: JobSkills, text?: string): Promise<void> {
  const key = jobCacheKey(url);
  if (!key) return;
  await storage.set({ [JOB_SKILLS_CACHE_KEY]: putCached(await readCache(storage), key, skills, text ? textHash(text) : undefined) });
}

export async function clearJobSkillsCache(storage: CacheStorage): Promise<void> {
  await storage.set({ [JOB_SKILLS_CACHE_KEY]: {} });
}

// ---------- one call: cache → API (optional) → local ----------

export interface JobSkillsDeps {
  storage?: CacheStorage;
  /** POST /api/jobs/skills; omit (or useAi false) to stay local. Errors fall back to local extraction. */
  post?: (path: string, body: JobSkillsRequest) => Promise<unknown>;
  useAi?: boolean;
  now?: () => Date;
}

/**
 * Skills for the posting at `url`. Uses the cache first. API answers are re-validated here against the same text (an
 * answer can only lose skills that are not written in the posting), and any failure falls back to local extraction.
 */
export async function getJobSkills(input: { url?: string; text: string; title?: string }, deps: JobSkillsDeps = {}): Promise<JobSkills> {
  const now = deps.now ?? (() => new Date());
  const text = (input.text ?? "").slice(0, MAX_JOB_TEXT_CHARS);
  const title = input.title?.slice(0, MAX_JOB_TITLE_CHARS);
  if (input.url && deps.storage) {
    const hit = await readCachedJobSkills(deps.storage, input.url, now(), text);
    if (hit) return hit;
  }
  let result: JobSkills | undefined;
  if (deps.useAi && deps.post && text.trim().length >= 80) {
    try {
      const answer = await deps.post("/api/jobs/skills", title ? { text, title } : { text });
      if (isJobSkills(answer)) {
        const checked = validateSkills(`${title ?? ""}\n${text}`, answer.skills);
        result = { skills: checked, source: answer.source, cachedAt: now().toISOString() };
      }
    } catch { /* fall back to local */ }
  }
  result ??= localJobSkills(text, title, now());
  if (input.url && deps.storage) await writeCachedJobSkills(deps.storage, input.url, result, text).catch(() => undefined);
  return result;
}
