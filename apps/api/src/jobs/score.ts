// Feed ranking. Deliberately simple and deterministic so it can be explained and tested:
//   +3 per résumé skill named in the job's title or description (word match, at most 8 skills → 24)
//   +6 when the title contains one of your target roles
//   +3 when the location contains one of your locations; +2 for "remote" when you accept remote work
//   +0..3 recency: 3 for today, falling by 1 every 10 days
// Ties break on newer posting, then id. "matched" lists the skills found, to explain the score.

export interface ScoreInput { title: string; location: string; description: string; postedAt?: string | null }
export interface ScorePrefs { roles: string[]; locations: string[]; remoteOk: boolean; skills: string[] }
export interface Score { score: number; matched: string[]; roleMatch: boolean; locationMatch: boolean }

const norm = (s: string) => s.normalize("NFKC").toLocaleLowerCase();
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Whole-word (or whole-token for C++/C#/.NET style) containment. */
export function mentions(haystack: string, phrase: string): boolean {
  const p = norm(phrase).trim();
  if (!p) return false;
  return new RegExp(`(^|[^\\p{L}\\p{N}+#.])${escape(p)}($|[^\\p{L}\\p{N}+#])`, "u").test(norm(haystack));
}

export function scoreJob(job: ScoreInput, prefs: ScorePrefs, now = Date.now()): Score {
  const text = `${job.title}\n${job.description}`;
  const matched = [...new Set(prefs.skills.map((s) => s.trim()).filter((s) => s.length >= 1 && s.length <= 60))].filter((s) => mentions(text, s));
  const roleMatch = prefs.roles.some((r) => mentions(job.title, r));
  const locationMatch = prefs.locations.some((l) => l.trim() && norm(job.location).includes(norm(l.trim())));
  const remote = prefs.remoteOk && /\bremote\b/i.test(`${job.location} ${job.title}`);
  let recency = 0;
  if (job.postedAt) {
    const age = (now - Date.parse(job.postedAt)) / 86_400_000;
    if (Number.isFinite(age)) recency = Math.max(0, Math.min(3, 3 - Math.max(0, age) / 10));
  }
  const score = Math.min(matched.length, 8) * 3 + (roleMatch ? 6 : 0) + (locationMatch ? 3 : 0) + (remote ? 2 : 0) + recency;
  return { score: Math.round(score * 100) / 100, matched, roleMatch, locationMatch };
}

export function rankJobs<T extends ScoreInput & { id: string }>(jobs: T[], prefs: ScorePrefs, now = Date.now()): Array<T & Score> {
  return jobs.map((j) => ({ ...j, ...scoreJob(j, prefs, now) }))
    .sort((a, b) => b.score - a.score || (Date.parse(b.postedAt ?? "") || 0) - (Date.parse(a.postedAt ?? "") || 0) || a.id.localeCompare(b.id));
}
