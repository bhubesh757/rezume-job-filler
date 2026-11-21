// In-memory draft limits shared by the whole server: 3 per minute and 50 per UTC day.
// Nothing is persisted or logged. Limits reset when the API restarts.

export const DRAFTS_PER_MINUTE = 3;
export const DRAFTS_PER_DAY = 50;
// Tailoring sends a whole résumé to the AI provider, so it gets its own budget.
export const TAILORS_PER_MINUTE = 5;
export const TAILORS_PER_DAY = 100;

interface Usage { day: string; count: number; recent: number[] }

export class DraftLimiter {
  private readonly usage = new Map<string, Usage>();

  constructor(private readonly perMinute = DRAFTS_PER_MINUTE, private readonly perDay = DRAFTS_PER_DAY, private readonly noun = "AI draft") {}

  /** Records one draft when allowed; otherwise returns a user-facing reason. */
  take(key = "server", now = Date.now()): { ok: true; remainingToday: number } | { ok: false; message: string } {
    const day = new Date(now).toISOString().slice(0, 10);
    const current = this.usage.get(key);
    const entry: Usage = current && current.day === day ? current : { day, count: 0, recent: [] };
    entry.recent = entry.recent.filter((t) => now - t < 60_000);
    if (entry.count >= this.perDay) return { ok: false, message: `Daily ${this.noun} limit reached (${this.perDay} per day). It resets at midnight UTC.${this.noun === "AI draft" ? " You can still answer questions yourself." : ""}` };
    if (entry.recent.length >= this.perMinute) return { ok: false, message: `Too many ${this.noun}s in a minute (limit ${this.perMinute}). Wait a moment and try again.` };
    entry.count += 1;
    entry.recent.push(now);
    this.usage.set(key, entry);
    if (this.usage.size > 1000) for (const [k, v] of this.usage) if (v.day !== day) this.usage.delete(k);
    return { ok: true, remainingToday: this.perDay - entry.count };
  }
}
