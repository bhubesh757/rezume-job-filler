// DuplicateApplicationDetector: local cache of submitted job URL hashes (chrome.storage.local), so the same job is not
// applied to twice. URLs are normalized (tracking params, fragments and trailing slashes removed) and stored as SHA-256.
import { sha256Hex } from "./crypto";
import type { KeyValueStore } from "./storage";
import { systemClock, type Clock } from "./CacheManager";

const STORAGE = "af.submitted";
const TRACKING = /^(utm_.*|gh_src|gh_jid_src|source|src|ref|referrer|refid|trk|trackingid|lever-source|lever-origin|fbclid|gclid|mc_cid|mc_eid)$/i;

export function normalizeJobUrl(url: string): string {
  try {
    const u = new URL(url);
    u.hash = "";
    for (const key of [...u.searchParams.keys()]) if (TRACKING.test(key)) u.searchParams.delete(key);
    u.searchParams.sort();
    const path = u.pathname.replace(/\/(apply|application)\/?$/i, "").replace(/\/+$/, "") || "/";
    return `${u.protocol}//${u.host.toLowerCase()}${path}${u.search}`;
  } catch {
    return url.trim();
  }
}

export const jobUrlHash = (url: string): string => sha256Hex(normalizeJobUrl(url));

export interface SubmittedEntry { at: number }

export class DuplicateApplicationDetector {
  constructor(private readonly store: KeyValueStore, private readonly clock: Clock = systemClock) {}

  private async all(): Promise<Record<string, SubmittedEntry>> { return (await this.store.get<Record<string, SubmittedEntry>>(STORAGE)) ?? {}; }

  async isDuplicate(url: string): Promise<boolean> { return Boolean((await this.all())[jobUrlHash(url)]); }

  async markSubmitted(url: string): Promise<string> {
    const hash = jobUrlHash(url);
    const all = await this.all();
    all[hash] = { at: this.clock.now() };
    await this.store.set(STORAGE, all);
    return hash;
  }

  async forget(url: string): Promise<void> {
    const all = await this.all();
    delete all[jobUrlHash(url)];
    await this.store.set(STORAGE, all);
  }

  async count(): Promise<number> { return Object.keys(await this.all()).length; }
}
