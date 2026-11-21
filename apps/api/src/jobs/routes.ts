// Job feed routes: your sources (company boards), preferences, the ranked feed, and save/hide marks.
// Board postings are cached in the shared `jobs` table (public data); everything about you is per user.
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { ResumeProfile } from "@rezume/contracts";
import type { Db } from "../db/index.js";
import type { AccountApi } from "../account/auth.js";
import { BOARD_KINDS, SLUG, fetchBoard, type BoardKind } from "./boards.js";
import { rankJobs } from "./score.js";

export const MAX_SOURCES = 30;
const STALE_MS = 60 * 60_000;

type JobRow = { id: string; kind: string; slug: string; title: string; company: string; location: string; url: string; description: string; posted_at: unknown };
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v == null ? null : String(v));

export interface JobsDeps { db: Db; account: AccountApi; fetch?: typeof fetch; now?: () => number }

export function registerJobs(app: FastifyInstance, deps: JobsDeps) {
  const { db, account } = deps;
  const now = deps.now ?? Date.now;
  const inFlight = new Map<string, Promise<void>>();

  /** Fetches one board and replaces its cached postings. Concurrent calls for the same board share one fetch. */
  function refreshBoard(kind: BoardKind, slug: string): Promise<void> {
    const key = `${kind}:${slug}`;
    const running = inFlight.get(key);
    if (running) return running;
    const task = (async () => {
      const at = new Date(now()).toISOString();
      try {
        const jobs = await fetchBoard(kind, slug, deps.fetch);
        const ids = jobs.map((j) => `${kind}:${slug}:${j.externalId}`);
        for (let i = 0; i < jobs.length; i += 50) {
          const chunk = jobs.slice(i, i + 50);
          const values: unknown[] = [];
          const rows = chunk.map((j, k) => {
            values.push(ids[i + k], kind, slug, j.title, j.company, j.location, j.url, j.description, j.postedAt ?? null, at);
            const b = k * 10;
            return `($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6}, $${b + 7}, $${b + 8}, $${b + 9}, $${b + 10})`;
          });
          await db.query(`INSERT INTO jobs (id, kind, slug, title, company, location, url, description, posted_at, fetched_at) VALUES ${rows.join(", ")}
            ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, company = EXCLUDED.company, location = EXCLUDED.location, url = EXCLUDED.url,
            description = EXCLUDED.description, posted_at = EXCLUDED.posted_at, fetched_at = EXCLUDED.fetched_at`, values);
        }
        await db.query("DELETE FROM jobs WHERE kind = $1 AND slug = $2 AND fetched_at < $3", [kind, slug, at]);
        await db.query(`INSERT INTO board_fetches (kind, slug, fetched_at, ok, message) VALUES ($1, $2, $3, true, $4)
          ON CONFLICT (kind, slug) DO UPDATE SET fetched_at = $3, ok = true, message = $4`, [kind, slug, at, `${jobs.length} open roles`]);
      } catch (error) {
        const message = error instanceof Error ? error.message.slice(0, 200) : "Could not read this board.";
        await db.query(`INSERT INTO board_fetches (kind, slug, fetched_at, ok, message) VALUES ($1, $2, $3, false, $4)
          ON CONFLICT (kind, slug) DO UPDATE SET fetched_at = $3, ok = false, message = $4`, [kind, slug, at, message]).catch(() => undefined);
      }
    })().finally(() => inFlight.delete(key));
    inFlight.set(key, task);
    return task;
  }

  async function sourcesWithStatus(userId: string) {
    const { rows } = await db.query<{ kind: BoardKind; slug: string; fetched_at: unknown; ok: boolean | null; message: string | null }>(
      `SELECT s.kind, s.slug, f.fetched_at, f.ok, f.message FROM job_sources s LEFT JOIN board_fetches f ON f.kind = s.kind AND f.slug = s.slug
       WHERE s.user_id = $1 ORDER BY s.added_at`, [userId]);
    return rows.map((r) => ({ kind: r.kind, slug: r.slug, fetchedAt: iso(r.fetched_at), ok: r.ok, message: r.message, refreshing: inFlight.has(`${r.kind}:${r.slug}`) }));
  }

  /** Starts background fetches for this user's boards that are missing or older than an hour (or all, when forced). */
  async function refreshStale(userId: string, force = false): Promise<Promise<void>[]> {
    const sources = await sourcesWithStatus(userId);
    return sources.filter((s) => force || !s.fetchedAt || now() - Date.parse(s.fetchedAt) > STALE_MS).map((s) => refreshBoard(s.kind, s.slug));
  }

  async function preferences(userId: string) {
    const row = (await db.query<{ roles: string[]; locations: string[]; remote_ok: boolean; feed_resume_id: string | null }>(
      "SELECT roles, locations, remote_ok, feed_resume_id FROM job_preferences WHERE user_id = $1", [userId])).rows[0];
    return { roles: row?.roles ?? [], locations: row?.locations ?? [], remoteOk: row?.remote_ok ?? true, feedResumeId: row?.feed_resume_id ?? null };
  }

  const prefsBody = z.object({
    roles: z.array(z.string().trim().min(1).max(80)).max(20), locations: z.array(z.string().trim().min(1).max(80)).max(20),
    remoteOk: z.boolean(), feedResumeId: z.string().max(100).nullable(),
  }).strict();

  app.get("/api/me/job-preferences", async (request, reply) => {
    const user = await account.requireUser(request, reply); if (!user) return;
    return { preferences: await preferences(user.id) };
  });
  app.put("/api/me/job-preferences", async (request, reply) => {
    const user = await account.requireUser(request, reply); if (!user) return;
    const parsed = prefsBody.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_request", message: "Up to 20 roles and 20 locations, 80 characters each." });
    const p = parsed.data;
    if (p.feedResumeId && !(await db.query("SELECT 1 FROM resumes WHERE id = $1 AND user_id = $2", [p.feedResumeId, user.id])).rows[0]) {
      return reply.code(404).send({ error: "not_found", message: "That résumé was not found." });
    }
    await db.query(`INSERT INTO job_preferences (user_id, roles, locations, remote_ok, feed_resume_id, updated_at) VALUES ($1, $2, $3, $4, $5, now())
      ON CONFLICT (user_id) DO UPDATE SET roles = $2, locations = $3, remote_ok = $4, feed_resume_id = $5, updated_at = now()`,
      [user.id, p.roles, p.locations, p.remoteOk, p.feedResumeId]);
    return { preferences: await preferences(user.id) };
  });

  app.get("/api/me/job-sources", async (request, reply) => {
    const user = await account.requireUser(request, reply); if (!user) return;
    return { sources: await sourcesWithStatus(user.id) };
  });
  const sourceBody = z.object({ kind: z.enum(BOARD_KINDS as [BoardKind, ...BoardKind[]]), slug: z.string().trim().regex(SLUG) }).strict();
  app.post("/api/me/job-sources", async (request, reply) => {
    const user = await account.requireUser(request, reply); if (!user) return;
    const parsed = sourceBody.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_request", message: "Pick Greenhouse, Lever or Ashby and enter the company's board name (letters, numbers, - _ .)." });
    const { kind } = parsed.data; const slug = parsed.data.slug.toLowerCase();
    const n = Number((await db.query<{ n: string | number }>("SELECT count(*) AS n FROM job_sources WHERE user_id = $1", [user.id])).rows[0].n);
    if (n >= MAX_SOURCES) return reply.code(409).send({ error: "limit_reached", message: `You can follow up to ${MAX_SOURCES} job boards.` });
    await db.query("INSERT INTO job_sources (user_id, kind, slug) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [user.id, kind, slug]);
    await refreshBoard(kind, slug); // first fetch inline so the user sees right away whether the board exists
    return reply.code(201).send({ sources: await sourcesWithStatus(user.id) });
  });
  app.delete<{ Params: { kind: string; slug: string } }>("/api/me/job-sources/:kind/:slug", async (request, reply) => {
    const user = await account.requireUser(request, reply); if (!user) return;
    const { rows } = await db.query("DELETE FROM job_sources WHERE user_id = $1 AND kind = $2 AND slug = $3 RETURNING slug", [user.id, request.params.kind, request.params.slug.toLowerCase()]);
    if (!rows[0]) return reply.code(404).send({ error: "not_found", message: "Not found." });
    return { sources: await sourcesWithStatus(user.id) };
  });

  app.post("/api/me/jobs/refresh", async (request, reply) => {
    const user = await account.requireUser(request, reply); if (!user) return;
    const started = await refreshStale(user.id, true);
    return reply.code(202).send({ refreshing: started.length });
  });

  const feedQuery = z.object({ q: z.string().max(100).optional(), view: z.enum(["all", "saved", "hidden"]).default("all"), limit: z.coerce.number().int().min(1).max(200).default(60) });
  app.get("/api/me/jobs", async (request, reply) => {
    const user = await account.requireUser(request, reply); if (!user) return;
    const parsed = feedQuery.safeParse(request.query);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_request", message: "Unknown feed filter." });
    const { q, view, limit } = parsed.data;
    void refreshStale(user.id); // background; the next load shows newer postings
    const prefs = await preferences(user.id);
    let skills: string[] = [];
    if (prefs.feedResumeId) {
      const row = (await db.query<{ profile: ResumeProfile }>("SELECT profile FROM resumes WHERE id = $1 AND user_id = $2", [prefs.feedResumeId, user.id])).rows[0];
      skills = row?.profile?.skills?.map((s) => s.name) ?? [];
    }
    const markFilter = view === "all" ? "AND m.mark IS DISTINCT FROM 'hidden'" : view === "saved" ? "AND m.mark = 'saved'" : "AND m.mark = 'hidden'";
    const params: unknown[] = [user.id];
    let search = "";
    if (q?.trim()) { params.push(`%${q.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`); search = "AND (j.title ILIKE $2 OR j.company ILIKE $2 OR j.location ILIKE $2)"; }
    const { rows } = await db.query<JobRow & { mark: string | null }>(
      `SELECT j.id, j.kind, j.slug, j.title, j.company, j.location, j.url, j.description, j.posted_at, m.mark
       FROM jobs j JOIN job_sources s ON s.kind = j.kind AND s.slug = j.slug AND s.user_id = $1
       LEFT JOIN job_marks m ON m.job_id = j.id AND m.user_id = $1
       WHERE true ${markFilter} ${search} LIMIT 5000`, params);
    const ranked = rankJobs(rows.map((r) => ({ ...r, postedAt: iso(r.posted_at) })), { ...prefs, skills }, now());
    return {
      jobs: ranked.slice(0, limit).map((j) => ({
        id: j.id, title: j.title, company: j.company, location: j.location, url: j.url, postedAt: j.postedAt, source: `${j.kind}/${j.slug}`,
        mark: j.mark, score: j.score, matched: j.matched, roleMatch: j.roleMatch, locationMatch: j.locationMatch,
        snippet: j.description.slice(0, 280),
      })),
      total: ranked.length,
      usingResume: Boolean(prefs.feedResumeId && skills.length),
      sources: await sourcesWithStatus(user.id),
    };
  });

  app.get<{ Params: { id: string } }>("/api/me/jobs/:id", async (request, reply) => {
    const user = await account.requireUser(request, reply); if (!user) return;
    const row = (await db.query<JobRow>(
      `SELECT j.id, j.kind, j.slug, j.title, j.company, j.location, j.url, j.description, j.posted_at FROM jobs j
       JOIN job_sources s ON s.kind = j.kind AND s.slug = j.slug AND s.user_id = $2 WHERE j.id = $1`, [request.params.id, user.id])).rows[0];
    if (!row) return reply.code(404).send({ error: "not_found", message: "Not found." });
    return { job: { id: row.id, title: row.title, company: row.company, location: row.location, url: row.url, description: row.description, postedAt: iso(row.posted_at) } };
  });

  const markBody = z.object({ mark: z.enum(["saved", "hidden", "none"]) }).strict();
  app.post<{ Params: { id: string } }>("/api/me/jobs/:id/mark", async (request, reply) => {
    const user = await account.requireUser(request, reply); if (!user) return;
    const parsed = markBody.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_request", message: "Mark must be saved, hidden or none." });
    const id = request.params.id.slice(0, 300);
    if (parsed.data.mark === "none") await db.query("DELETE FROM job_marks WHERE user_id = $1 AND job_id = $2", [user.id, id]);
    else {
      const visible = (await db.query("SELECT 1 FROM jobs j JOIN job_sources s ON s.kind = j.kind AND s.slug = j.slug AND s.user_id = $2 WHERE j.id = $1", [id, user.id])).rows[0];
      if (!visible) return reply.code(404).send({ error: "not_found", message: "Not found." });
      await db.query("INSERT INTO job_marks (user_id, job_id, mark) VALUES ($1, $2, $3) ON CONFLICT (user_id, job_id) DO UPDATE SET mark = $3, at = now()", [user.id, id, parsed.data.mark]);
    }
    return { ok: true, mark: parsed.data.mark };
  });

  return { refreshBoard };
}
