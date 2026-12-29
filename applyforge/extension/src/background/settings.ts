// Settings (backend URL, kill switch) in chrome.storage.local; auth token in chrome.storage.session only.
import type { Settings } from "../shared/messages";
import type { CandidateProfile, FileSpec } from "../shared/types";
import { DEFAULT_BASE_URL } from "../core/ApiClient";
import type { KeyValueStore } from "../core/storage";

const SETTINGS = "af.settings";
const TOKEN = "af.auth.token";
const PROFILE = "af.profile";
const RESUME = "af.resume";

export function validBackendUrl(url: string): boolean {
  try {
    const u = new URL(url);
    if (u.username || u.password) return false;
    if (u.protocol === "https:") return true;
    return u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1");
  } catch { return false; }
}

export class SettingsStore {
  constructor(private readonly local: KeyValueStore, private readonly session: KeyValueStore) {}

  async get(): Promise<Settings> {
    const s = (await this.local.get<Partial<Settings>>(SETTINGS)) ?? {};
    return { backendUrl: s.backendUrl ?? DEFAULT_BASE_URL, killSwitch: s.killSwitch ?? false, signedInAs: s.signedInAs ?? null };
  }
  async set(patch: Partial<Settings>): Promise<Settings> {
    if (patch.backendUrl !== undefined && !validBackendUrl(patch.backendUrl)) throw new Error("Backend URL must be https://, or http://localhost / http://127.0.0.1");
    const next = { ...(await this.get()), ...patch };
    next.backendUrl = next.backendUrl.replace(/\/+$/, "");
    await this.local.set(SETTINGS, next);
    return next;
  }
  /** Forget the session, profile and resume kept in this browser. */
  async wipe(): Promise<void> {
    await this.setToken(null, null);
    await this.local.remove(PROFILE);
    await this.local.remove(RESUME);
  }
  token(): Promise<string | undefined> { return this.session.get<string>(TOKEN); }
  async setToken(token: string | null, email: string | null): Promise<void> {
    if (token) await this.session.set(TOKEN, token); else await this.session.remove(TOKEN);
    await this.set({ signedInAs: email });
  }
  profile(): Promise<CandidateProfile | undefined> { return this.local.get<CandidateProfile>(PROFILE); }
  setProfile(p: CandidateProfile): Promise<void> { return this.local.set(PROFILE, p); }
  resume(): Promise<FileSpec | undefined> { return this.local.get<FileSpec>(RESUME); }
  async setResume(f: FileSpec | null): Promise<void> { if (f) await this.local.set(RESUME, f); else await this.local.remove(RESUME); }
}
