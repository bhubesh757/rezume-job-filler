// Key-value storage abstraction so every service can run on chrome.storage.* in the extension and in memory in tests.

export interface KeyValueStore {
  get<T = unknown>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  remove(key: string): Promise<void>;
}

export class MemoryStore implements KeyValueStore {
  private readonly data = new Map<string, unknown>();
  async get<T>(key: string): Promise<T | undefined> {
    return this.data.has(key) ? (structuredClone(this.data.get(key)) as T) : undefined;
  }
  async set(key: string, value: unknown): Promise<void> { this.data.set(key, structuredClone(value)); }
  async remove(key: string): Promise<void> { this.data.delete(key); }
  get size(): number { return this.data.size; }
}

/** chrome.storage.session or chrome.storage.local. */
export class ChromeStore implements KeyValueStore {
  constructor(private readonly area: chrome.storage.StorageArea) {}
  async get<T>(key: string): Promise<T | undefined> {
    const result = await this.area.get(key);
    return result[key] as T | undefined;
  }
  async set(key: string, value: unknown): Promise<void> { await this.area.set({ [key]: value }); }
  async remove(key: string): Promise<void> { await this.area.remove(key); }
}

export function chromeAvailable(): boolean {
  const c = (globalThis as { chrome?: typeof chrome }).chrome;
  return Boolean(c?.storage?.local && c.runtime?.id);
}

export function sessionStore(): KeyValueStore {
  return chromeAvailable() ? new ChromeStore(chrome.storage.session) : new MemoryStore();
}
export function localStore(): KeyValueStore {
  return chromeAvailable() ? new ChromeStore(chrome.storage.local) : new MemoryStore();
}
