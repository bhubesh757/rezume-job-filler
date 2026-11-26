// Remote rules refresh (#17), background side. Downloads GET /api/rules at most every 6 hours (timestamp check, no
// alarms), keeps it in chrome.storage.local[RULES_CACHE_KEY] and falls back to what is cached / bundled on any
// error. Never fetches when no API connection is saved. The page engine validates the cached bundle again before
// using it (src/engine/rules/active.ts), so this side only screens out obvious junk before caching it.
//
// Do not import page-engine modules here (src/engine/**, the rules JSON): content.js must not share modules with
// the background (see vite.config.ts). Pure logic takes its I/O as `deps`, so tests use fakes.
import type * as Journey from "../journey/contracts";
import type { RulesCacheEntry } from "../../engine/rules/validate";
import { ACCESS_HEADER, CONNECTION_KEY, normalizeBaseUrl } from "../connection/apiConfig";

/** Same value as RULES_CACHE_KEY in features/journey/contracts.ts (typed against it, not imported at runtime). */
export const RULES_CACHE_KEY: typeof Journey.RULES_CACHE_KEY = "rezume.rules.v1";
export const RULES_REFRESH_MS = 6 * 60 * 60 * 1000;
export const RULES_PATH = "/api/rules";
export const RULES_MAX_BYTES = 256 * 1024;
export const RULES_TIMEOUT_MS = 15_000;
/** A checkedAt further than this in the future means the clock moved back: check again. */
const CLOCK_SKEW_MS = 5 * 60 * 1000;

export interface RulesResponse { status: number; headers: { get(name: string): string | null }; text(): Promise<string> }
export interface RulesRefreshDeps {
  now(): number;
  fetch(url: string, init: { headers: Record<string, string>; signal?: AbortSignal; cache?: RequestCache; credentials?: RequestCredentials }): Promise<RulesResponse>;
  storage: { get(key: string): Promise<Record<string, unknown>>; set(items: Record<string, unknown>): Promise<void> };
}

export type RefreshStatus = "no_api" | "fresh" | "updated" | "not_modified" | "failed";
export interface RefreshResult { status: RefreshStatus; entry?: RulesCacheEntry; error?: string }

/** A cache entry read from storage, or undefined when it is missing or malformed. */
export function asCacheEntry(value: unknown): RulesCacheEntry | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const e = value as Record<string, unknown>;
  if (typeof e.checkedAt !== "number" || !Number.isFinite(e.checkedAt)) return undefined;
  return {
    checkedAt: e.checkedAt,
    ...(e.bundle !== undefined ? { bundle: e.bundle } : {}),
    ...(typeof e.version === "string" ? { version: e.version } : {}),
    ...(typeof e.etag === "string" ? { etag: e.etag } : {}),
    ...(typeof e.fetchedAt === "number" && Number.isFinite(e.fetchedAt) ? { fetchedAt: e.fetchedAt } : {}),
    ...(typeof e.error === "string" ? { error: e.error } : {}),
  };
}

/** True when the last attempt is at least `interval` old (or there was none, or the clock went backwards). */
export function shouldRefresh(entry: RulesCacheEntry | undefined, now: number, interval = RULES_REFRESH_MS): boolean {
  if (!entry) return true;
  if (entry.checkedAt > now + CLOCK_SKEW_MS) return true;
  return now - entry.checkedAt >= interval;
}

/** The saved API base URL (https, or http on localhost), or undefined when no API is configured. */
export function apiBaseFrom(stored: unknown): { baseUrl: string; accessToken: string } | undefined {
  if (!stored || typeof stored !== "object") return undefined;
  const c = stored as { baseUrl?: unknown; accessToken?: unknown };
  if (typeof c.baseUrl !== "string" || !c.baseUrl.trim()) return undefined;
  const normalized = normalizeBaseUrl(c.baseUrl);
  if (!("url" in normalized)) return undefined;
  return { baseUrl: normalized.url, accessToken: typeof c.accessToken === "string" ? c.accessToken.trim() : "" };
}

/** Cheap screen before caching (the full validation runs in the page engine): JSON object, schema 1, version, size. */
export function precheckRules(text: string): { ok: true; bundle: Record<string, unknown>; version: string } | { ok: false; error: string } {
  if (text.length > RULES_MAX_BYTES) return { ok: false, error: "rules too large" };
  let value: unknown;
  try { value = JSON.parse(text); } catch { return { ok: false, error: "rules are not JSON" }; }
  if (!value || typeof value !== "object" || Array.isArray(value)) return { ok: false, error: "rules are not an object" };
  const b = value as Record<string, unknown>;
  if (b.schema !== 1) return { ok: false, error: "unsupported rules schema" };
  if (typeof b.version !== "string" || !/^\d{4}\.\d{1,2}\.\d{1,2}-\d{1,4}$/.test(b.version)) return { ok: false, error: "rules version missing" };
  return { ok: true, bundle: b, version: b.version };
}

async function save(deps: RulesRefreshDeps, entry: RulesCacheEntry): Promise<void> {
  try { await deps.storage.set({ [RULES_CACHE_KEY]: entry }); } catch { /* storage full or unavailable: keep going with what we have */ }
}

/**
 * One refresh step. Skips without any network access when no API is saved or the last attempt is under 6 hours
 * old (unless `force`). Sends If-None-Match with the cached ETag; a 304 keeps the cached bundle. Any failure keeps
 * the previous bundle (or none, meaning the bundled rules) and is remembered so it is not retried until 6 hours pass.
 */
export async function refreshRules(deps: RulesRefreshDeps, options: { force?: boolean } = {}): Promise<RefreshResult> {
  let connection: { baseUrl: string; accessToken: string } | undefined;
  let previous: RulesCacheEntry | undefined;
  try {
    connection = apiBaseFrom((await deps.storage.get(CONNECTION_KEY))?.[CONNECTION_KEY]);
    if (!connection) return { status: "no_api" };
    previous = asCacheEntry((await deps.storage.get(RULES_CACHE_KEY))?.[RULES_CACHE_KEY]);
  } catch {
    return { status: "failed", error: "storage unavailable" };
  }
  const now = deps.now();
  if (!options.force && !shouldRefresh(previous, now)) return { status: "fresh", entry: previous };

  // The previous entry without its old error, stamped with this attempt.
  const { error: _oldError, ...kept } = previous ?? { checkedAt: now };
  const keep = (error: string): RulesCacheEntry => ({ ...kept, checkedAt: now, error });
  const headers: Record<string, string> = { accept: "application/json" };
  if (previous?.bundle !== undefined && previous.etag) headers["if-none-match"] = previous.etag;
  if (connection.accessToken) headers[ACCESS_HEADER] = connection.accessToken;

  const controller = typeof AbortController !== "undefined" ? new AbortController() : undefined;
  const timer = controller ? setTimeout(() => controller.abort(), RULES_TIMEOUT_MS) : undefined;
  try {
    const response = await deps.fetch(`${connection.baseUrl}${RULES_PATH}`, { headers, signal: controller?.signal, cache: "no-cache", credentials: "omit" });
    if (response.status === 304 && previous?.bundle !== undefined) {
      const entry: RulesCacheEntry = { ...kept, checkedAt: now, fetchedAt: now };
      await save(deps, entry);
      return { status: "not_modified", entry };
    }
    if (response.status !== 200) {
      const entry = keep(`HTTP ${response.status}`);
      await save(deps, entry);
      return { status: "failed", entry, error: entry.error };
    }
    // Refuse an oversized body before buffering it when the server states its size.
    const declared = Number(response.headers.get("content-length") ?? "");
    if (Number.isFinite(declared) && declared > RULES_MAX_BYTES) {
      const entry = keep("rules too large");
      await save(deps, entry);
      return { status: "failed", entry, error: entry.error };
    }
    const text = await response.text();
    const checked = precheckRules(text);
    if (!checked.ok) {
      const entry = keep(checked.error);
      await save(deps, entry);
      return { status: "failed", entry, error: checked.error };
    }
    const etag = response.headers.get("etag") ?? undefined;
    const entry: RulesCacheEntry = { bundle: checked.bundle, version: checked.version, ...(etag && etag.length <= 200 ? { etag } : {}), fetchedAt: now, checkedAt: now };
    await save(deps, entry);
    return { status: "updated", entry };
  } catch {
    const entry = keep("network error");
    await save(deps, entry);
    return { status: "failed", entry, error: entry.error };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Real dependencies for the background service worker (undefined outside Chrome). */
export function chromeRulesDeps(): RulesRefreshDeps | undefined {
  const c = (globalThis as typeof globalThis & { chrome?: typeof chrome }).chrome;
  const local = c?.storage?.local;
  if (!local || typeof fetch !== "function") return undefined;
  return {
    now: () => Date.now(),
    fetch: (url, init) => fetch(url, init),
    storage: { get: (key) => local.get(key) as Promise<Record<string, unknown>>, set: (items) => local.set(items) },
  };
}

/** Background hook: refresh if due; never throws. */
export function refreshRulesInBackground(): void {
  const deps = chromeRulesDeps();
  if (deps) void refreshRules(deps).catch(() => undefined);
}
