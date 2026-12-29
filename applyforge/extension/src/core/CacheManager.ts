// CacheManager: TTL cache over a KeyValueStore (chrome.storage.session for per-session data, .local for longer-lived).
import type { KeyValueStore } from "./storage";

export interface Clock { now(): number }
export const systemClock: Clock = { now: () => Date.now() };

interface Entry<T> { value: T; expiresAt: number | null }

export class CacheManager {
  constructor(private readonly store: KeyValueStore, private readonly clock: Clock = systemClock, private readonly prefix = "af.cache.") {}

  async get<T>(key: string): Promise<T | undefined> {
    const entry = await this.store.get<Entry<T>>(this.prefix + key);
    if (!entry) return undefined;
    if (entry.expiresAt !== null && this.clock.now() >= entry.expiresAt) {
      await this.store.remove(this.prefix + key);
      return undefined;
    }
    return entry.value;
  }

  /** ttlMs null = no expiry. */
  async set<T>(key: string, value: T, ttlMs: number | null): Promise<void> {
    if (ttlMs !== null && (!Number.isFinite(ttlMs) || ttlMs <= 0)) throw new Error("ttlMs must be a positive number or null");
    const entry: Entry<T> = { value, expiresAt: ttlMs === null ? null : this.clock.now() + ttlMs };
    await this.store.set(this.prefix + key, entry);
  }

  async delete(key: string): Promise<void> { await this.store.remove(this.prefix + key); }

  /** Returns the cached value, or computes, stores and returns it. */
  async getOrSet<T>(key: string, ttlMs: number | null, compute: () => Promise<T>): Promise<T> {
    const hit = await this.get<T>(key);
    if (hit !== undefined) return hit;
    const value = await compute();
    await this.set(key, value, ttlMs);
    return value;
  }
}
