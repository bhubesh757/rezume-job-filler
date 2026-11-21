// Signed-in data routes: résumés (versioned, 409 on stale writes), tailoring, saved answers, applications,
// import from an extension backup, and export. Every query is scoped by the signed-in user's id, so another
// user's ids behave exactly like ids that do not exist (404).
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { applyTailoringSuggestion } from "@rezume/analysis";
import type { ResumeProfile, TailoringSuggestion } from "@rezume/contracts";
import type { Db } from "../db/index.js";
import { profileSchema } from "../validation.js";
import { tailorResume } from "../tailoring/service.js";
import { DraftLimiter, TAILORS_PER_DAY, TAILORS_PER_MINUTE } from "../autofill/limits.js";
import type { AccountApi } from "./auth.js";

export const MAX_RESUMES = 200;
export const MAX_ANSWERS = 500;
export const MAX_APPLICATIONS = 2000;
const OUTCOMES = ["heard_back", "interviewing", "offer", "rejected", "no_response"] as const;

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v == null ? null : String(v));
const idParam = z.object({ id: z.string().min(1).max(100) });
const notFound = { error: "not_found", message: "Not found." };

/** Same posting regardless of query strings/fragments (matches the extension's tracker). */
export function postingKey(url: string): string {
  try { const u = new URL(url); return `${u.hostname}${u.pathname}`.replace(/\/+$/, "").toLowerCase(); } catch { return url.toLowerCase(); }
}

type ResumeRow = { id: string; label: string; profile: ResumeProfile; version: number; tailored_from: string | null; job_title: string | null; job_company: string | null; job_url: string | null; archived_at: unknown; created_at: unknown; updated_at: unknown };
const resumeSummary = (r: ResumeRow) => ({
  id: r.id, label: r.label, version: r.version, tailoredFrom: r.tailored_from, jobTitle: r.job_title, jobCompany: r.job_company, jobUrl: r.job_url,
  archivedAt: iso(r.archived_at), createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  skills: Array.isArray(r.profile?.skills) ? r.profile.skills.length : 0,
});
const RESUME_COLUMNS = "id, label, profile, version, tailored_from, job_title, job_company, job_url, archived_at, created_at, updated_at";

type AppRow = { id: string; url: string; title: string; company: string; status: string; outcome: string | null; notes: string | null; filled_count: number; resume_name: string | null; started_at: unknown; submitted_at: unknown; updated_at: unknown };
const application = (a: AppRow) => ({
  id: a.id, url: a.url, title: a.title, company: a.company, status: a.status, outcome: a.outcome, notes: a.notes, filledCount: a.filled_count,
  resumeName: a.resume_name, startedAt: iso(a.started_at), submittedAt: iso(a.submitted_at), updatedAt: iso(a.updated_at),
});

const resumeCreate = z.object({ label: z.string().trim().min(1).max(120), profile: profileSchema }).strict();
const resumeUpdate = z.object({ version: z.number().int().positive(), label: z.string().trim().min(1).max(120).optional(), profile: profileSchema.optional() }).strict();
const tailorBody = z.object({ jobDescription: z.string().min(20).max(40_000), jobTitle: z.string().max(300).optional() }).strict();
const tailoredBody = z.object({
  runId: z.string().min(1).max(100), acceptedIds: z.array(z.string().max(100)).min(1).max(30),
  label: z.string().trim().max(120).optional(), jobCompany: z.string().max(200).optional(), jobUrl: z.string().url().max(2000).optional(),
}).strict();
const answerBody = z.object({ question: z.string().trim().min(1).max(200), answer: z.string().trim().min(1).max(4000) }).strict();
const appUpsert = z.object({
  url: z.string().url().max(2000), title: z.string().max(300).default(""), company: z.string().max(200).default(""),
  status: z.enum(["in_progress", "submitted"]).optional(), filledCount: z.number().int().min(0).max(1000).optional(), resumeName: z.string().max(200).optional(),
}).strict();
const appPatch = z.object({
  status: z.enum(["in_progress", "submitted"]).optional(), outcome: z.enum(OUTCOMES).nullable().optional(), notes: z.string().max(500).nullable().optional(),
  title: z.string().max(300).optional(), company: z.string().max(200).optional(),
}).strict();

// Backup produced by the extension's "Download a backup (JSON)". File bytes are not needed (and are stripped by the web app).
const backupBody = z.object({
  app: z.literal("rezume-job-filler"), format: z.literal(1),
  data: z.object({
    "rezume.profile.v1": z.unknown().optional(),
    "rezume.answers.v1": z.array(z.object({ question: z.string(), answer: z.string() }).passthrough()).max(MAX_ANSWERS).optional(),
    "rezume.applications.v1": z.array(z.object({ url: z.string(), title: z.string().optional(), company: z.string().optional(), status: z.string().optional(), outcome: z.string().optional(), notes: z.string().optional(), filledCount: z.number().optional(), resumeName: z.string().optional(), startedAt: z.string().optional(), submittedAt: z.string().optional() }).passthrough()).max(MAX_APPLICATIONS).optional(),
    "rezume.library.v1": z.object({ versions: z.array(z.object({ name: z.string(), profile: z.unknown().optional(), job: z.object({ title: z.string().optional(), company: z.string().optional(), url: z.string().optional() }).partial().optional() }).passthrough()).max(MAX_RESUMES) }).passthrough().optional(),
  }).passthrough(),
}).passthrough();

export function registerMe(app: FastifyInstance, db: Db, account: AccountApi) {
  const tailorLimiter = new DraftLimiter(TAILORS_PER_MINUTE, TAILORS_PER_DAY, "tailoring request");

  async function loadResume(userId: string, id: string): Promise<ResumeRow | undefined> {
    return (await db.query<ResumeRow>(`SELECT ${RESUME_COLUMNS} FROM resumes WHERE id = $1 AND user_id = $2`, [id, userId])).rows[0];
  }
  async function count(table: "resumes" | "answers" | "applications", userId: string) {
    return Number((await db.query<{ n: string | number }>(`SELECT count(*) AS n FROM ${table} WHERE user_id = $1`, [userId])).rows[0].n);
  }
  async function insertResume(userId: string, label: string, profile: ResumeProfile, extra: { tailoredFrom?: string; jobTitle?: string; jobCompany?: string; jobUrl?: string } = {}) {
    const id = randomUUID();
    await db.query("INSERT INTO resumes (id, user_id, label, profile, tailored_from, job_title, job_company, job_url) VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8)",
      [id, userId, label.slice(0, 120), JSON.stringify(profile), extra.tailoredFrom ?? null, extra.jobTitle ?? null, extra.jobCompany ?? null, extra.jobUrl ?? null]);
    return id;
  }

  // ---------- résumés ----------
  app.get("/api/me/resumes", async (request, reply) => {
    const user = await account.requireUser(request, reply); if (!user) return;
    const { rows } = await db.query<ResumeRow>(`SELECT ${RESUME_COLUMNS} FROM resumes WHERE user_id = $1 ORDER BY archived_at NULLS FIRST, updated_at DESC`, [user.id]);
    return { resumes: rows.map(resumeSummary) };
  });

  app.post("/api/me/resumes", async (request, reply) => {
    const user = await account.requireUser(request, reply); if (!user) return;
    const parsed = resumeCreate.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_request", message: "Send a label and a résumé profile." });
    if (await count("resumes", user.id) >= MAX_RESUMES) return reply.code(409).send({ error: "limit_reached", message: `You can keep up to ${MAX_RESUMES} résumés. Delete some first.` });
    const id = await insertResume(user.id, parsed.data.label, parsed.data.profile as ResumeProfile);
    return reply.code(201).send({ resume: resumeSummary((await loadResume(user.id, id))!) });
  });

  app.get("/api/me/resumes/:id", async (request, reply) => {
    const user = await account.requireUser(request, reply); if (!user) return;
    const { id } = idParam.parse(request.params);
    const row = await loadResume(user.id, id);
    if (!row) return reply.code(404).send(notFound);
    return { resume: { ...resumeSummary(row), profile: row.profile } };
  });

  app.put("/api/me/resumes/:id", async (request, reply) => {
    const user = await account.requireUser(request, reply); if (!user) return;
    const { id } = idParam.parse(request.params);
    const parsed = resumeUpdate.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_request", message: "Send the version you edited and the changed label or profile." });
    const { version, label, profile } = parsed.data;
    // Optimistic concurrency: the write only lands if nobody saved since this version was loaded.
    const { rows } = await db.query<ResumeRow>(
      `UPDATE resumes SET label = COALESCE($3, label), profile = COALESCE($4::jsonb, profile), version = version + 1, updated_at = now()
       WHERE id = $1 AND user_id = $2 AND version = $5 RETURNING ${RESUME_COLUMNS}`,
      [id, user.id, label ?? null, profile ? JSON.stringify(profile) : null, version]);
    if (rows[0]) return { resume: { ...resumeSummary(rows[0]), profile: rows[0].profile } };
    const current = await loadResume(user.id, id);
    if (!current) return reply.code(404).send(notFound);
    return reply.code(409).send({ error: "stale", message: "This résumé was changed somewhere else. Reload it before saving.", currentVersion: current.version });
  });

  app.post("/api/me/resumes/:id/duplicate", async (request, reply) => {
    const user = await account.requireUser(request, reply); if (!user) return;
    const { id } = idParam.parse(request.params);
    const row = await loadResume(user.id, id);
    if (!row) return reply.code(404).send(notFound);
    if (await count("resumes", user.id) >= MAX_RESUMES) return reply.code(409).send({ error: "limit_reached", message: `You can keep up to ${MAX_RESUMES} résumés.` });
    const copy = await insertResume(user.id, `${row.label} (copy)`, row.profile);
    return reply.code(201).send({ resume: resumeSummary((await loadResume(user.id, copy))!) });
  });

  app.post("/api/me/resumes/:id/archive", async (request, reply) => {
    const user = await account.requireUser(request, reply); if (!user) return;
    const { id } = idParam.parse(request.params);
    const archived = z.object({ archived: z.boolean() }).safeParse(request.body);
    if (!archived.success) return reply.code(400).send({ error: "invalid_request", message: "Send {\"archived\": true|false}." });
    const { rows } = await db.query<ResumeRow>(`UPDATE resumes SET archived_at = ${archived.data.archived ? "now()" : "NULL"}, updated_at = now() WHERE id = $1 AND user_id = $2 RETURNING ${RESUME_COLUMNS}`, [id, user.id]);
    if (!rows[0]) return reply.code(404).send(notFound);
    return { resume: resumeSummary(rows[0]) };
  });

  app.delete("/api/me/resumes/:id", async (request, reply) => {
    const user = await account.requireUser(request, reply); if (!user) return;
    const { id } = idParam.parse(request.params);
    const { rows } = await db.query("DELETE FROM resumes WHERE id = $1 AND user_id = $2 RETURNING id", [id, user.id]);
    if (!rows[0]) return reply.code(404).send(notFound);
    await db.query("UPDATE job_preferences SET feed_resume_id = NULL WHERE user_id = $1 AND feed_resume_id = $2", [user.id, id]);
    return { ok: true };
  });

  // ---------- tailoring ----------
  app.post("/api/me/resumes/:id/tailor", async (request, reply) => {
    const user = await account.requireUser(request, reply); if (!user) return;
    const { id } = idParam.parse(request.params);
    const parsed = tailorBody.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_request", message: "Paste the job description (at least 20 characters)." });
    if (/^\s*https?:\/\/\S+\s*$/.test(parsed.data.jobDescription)) return reply.code(400).send({ error: "posting_is_link", message: "Paste the job description text, not a link to it." });
    const row = await loadResume(user.id, id);
    if (!row) return reply.code(404).send(notFound);
    const allowed = tailorLimiter.take(user.id);
    if (!allowed.ok) return reply.code(429).send({ error: "rate_limited", message: allowed.message });
    let result;
    try {
      result = await tailorResume({ profile: row.profile, jobDescription: parsed.data.jobDescription, jobTitle: parsed.data.jobTitle });
    } catch (error) {
      const message = error instanceof Error && /OPENAI_API_KEY|GEMINI_API_KEY|AI_PROVIDER|AI_MODEL|Gemini|AI provider/.test(error.message) ? error.message : "The tailoring provider is unavailable. Try again later.";
      return reply.code(503).send({ error: "provider_unavailable", message });
    }
    const runId = randomUUID();
    await db.query("INSERT INTO tailor_runs (id, user_id, resume_id, resume_version, job_title, job_description, suggestions) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)",
      [runId, user.id, id, row.version, parsed.data.jobTitle ?? null, parsed.data.jobDescription, JSON.stringify(result.suggestions)]);
    await db.query("DELETE FROM tailor_runs WHERE user_id = $1 AND created_at < now() - interval '7 days'", [user.id]);
    return { runId, ...result };
  });

  /** Saves a tailored copy with the accepted suggestions from a stored run. Blocked or flagged suggestions are refused. */
  app.post("/api/me/resumes/:id/tailored", async (request, reply) => {
    const user = await account.requireUser(request, reply); if (!user) return;
    const { id } = idParam.parse(request.params);
    const parsed = tailoredBody.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_request", message: "Choose at least one suggestion to keep." });
    const row = await loadResume(user.id, id);
    if (!row) return reply.code(404).send(notFound);
    const run = (await db.query<{ resume_version: number; job_title: string | null; suggestions: TailoringSuggestion[] }>(
      "SELECT resume_version, job_title, suggestions FROM tailor_runs WHERE id = $1 AND user_id = $2 AND resume_id = $3", [parsed.data.runId, user.id, id])).rows[0];
    if (!run) return reply.code(404).send({ error: "not_found", message: "That tailoring run has expired. Tailor again." });
    if (run.resume_version !== row.version) return reply.code(409).send({ error: "stale", message: "The base résumé changed after tailoring. Tailor again.", currentVersion: row.version });
    const chosen = run.suggestions.filter((s) => parsed.data.acceptedIds.includes(s.id));
    if (chosen.length !== new Set(parsed.data.acceptedIds).size) return reply.code(400).send({ error: "invalid_request", message: "One or more suggestions are not part of this run." });
    const unsafe = chosen.filter((s) => s.status === "blocked" || s.validationIssues.length > 0);
    if (unsafe.length) return reply.code(422).send({ error: "unsupported_claims", message: "Suggestions that failed the source checks cannot be saved. Leave them out.", ids: unsafe.map((s) => s.id) });
    const profile = chosen.reduce((p, s) => applyTailoringSuggestion(p, s), row.profile);
    const jobTitle = run.job_title ?? undefined;
    const label = parsed.data.label || `${row.label} · ${[jobTitle, parsed.data.jobCompany].filter(Boolean).join(" at ") || "tailored"}`;
    const copy = await insertResume(user.id, label, { ...profile, id: randomUUID(), updatedAt: new Date().toISOString() },
      { tailoredFrom: id, jobTitle, jobCompany: parsed.data.jobCompany, jobUrl: parsed.data.jobUrl });
    return reply.code(201).send({ resume: resumeSummary((await loadResume(user.id, copy))!) });
  });

  // ---------- saved answers ----------
  app.get("/api/me/answers", async (request, reply) => {
    const user = await account.requireUser(request, reply); if (!user) return;
    const { rows } = await db.query<{ id: string; question: string; answer: string; updated_at: unknown }>("SELECT id, question, answer, updated_at FROM answers WHERE user_id = $1 ORDER BY question", [user.id]);
    return { answers: rows.map((a) => ({ id: a.id, question: a.question, answer: a.answer, updatedAt: iso(a.updated_at) })) };
  });
  app.post("/api/me/answers", async (request, reply) => {
    const user = await account.requireUser(request, reply); if (!user) return;
    const parsed = answerBody.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_request", message: "Send a question (up to 200 characters) and an answer." });
    if (await count("answers", user.id) >= MAX_ANSWERS) return reply.code(409).send({ error: "limit_reached", message: `You can keep up to ${MAX_ANSWERS} answers.` });
    const id = randomUUID();
    await db.query("INSERT INTO answers (id, user_id, question, answer) VALUES ($1, $2, $3, $4)", [id, user.id, parsed.data.question, parsed.data.answer]);
    return reply.code(201).send({ answer: { id, ...parsed.data } });
  });
  app.put("/api/me/answers/:id", async (request, reply) => {
    const user = await account.requireUser(request, reply); if (!user) return;
    const { id } = idParam.parse(request.params);
    const parsed = answerBody.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_request", message: "Send a question and an answer." });
    const { rows } = await db.query("UPDATE answers SET question = $3, answer = $4, updated_at = now() WHERE id = $1 AND user_id = $2 RETURNING id", [id, user.id, parsed.data.question, parsed.data.answer]);
    if (!rows[0]) return reply.code(404).send(notFound);
    return { answer: { id, ...parsed.data } };
  });
  app.delete("/api/me/answers/:id", async (request, reply) => {
    const user = await account.requireUser(request, reply); if (!user) return;
    const { id } = idParam.parse(request.params);
    const { rows } = await db.query("DELETE FROM answers WHERE id = $1 AND user_id = $2 RETURNING id", [id, user.id]);
    if (!rows[0]) return reply.code(404).send(notFound);
    return { ok: true };
  });

  // ---------- applications ----------
  const APP_COLUMNS = "id, url, title, company, status, outcome, notes, filled_count, resume_name, started_at, submitted_at, updated_at";
  app.get("/api/me/applications", async (request, reply) => {
    const user = await account.requireUser(request, reply); if (!user) return;
    const { rows } = await db.query<AppRow>(`SELECT ${APP_COLUMNS} FROM applications WHERE user_id = $1 ORDER BY updated_at DESC LIMIT 500`, [user.id]);
    return { applications: rows.map(application) };
  });
  app.post("/api/me/applications", async (request, reply) => {
    const user = await account.requireUser(request, reply); if (!user) return;
    const parsed = appUpsert.safeParse(request.body);
    if (!parsed.success || !/^https?:/i.test(parsed.data.url)) return reply.code(400).send({ error: "invalid_request", message: "Send the posting's http(s) link." });
    const a = parsed.data;
    if (await count("applications", user.id) >= MAX_APPLICATIONS) return reply.code(409).send({ error: "limit_reached", message: `You can keep up to ${MAX_APPLICATIONS} applications.` });
    const { rows } = await db.query<AppRow>(
      `INSERT INTO applications (id, user_id, posting_key, url, title, company, status, filled_count, resume_name, submitted_at)
       VALUES ($1, $2, $3, $4, $5, $6, COALESCE($7, 'in_progress'), COALESCE($8, 0), $9, CASE WHEN $7 = 'submitted' THEN now() END)
       ON CONFLICT (user_id, posting_key) DO UPDATE SET
         title = COALESCE(NULLIF(EXCLUDED.title, ''), applications.title), company = COALESCE(NULLIF(EXCLUDED.company, ''), applications.company),
         status = CASE WHEN applications.status = 'submitted' THEN 'submitted' ELSE EXCLUDED.status END,
         submitted_at = COALESCE(applications.submitted_at, EXCLUDED.submitted_at),
         filled_count = GREATEST(applications.filled_count, EXCLUDED.filled_count), resume_name = COALESCE(EXCLUDED.resume_name, applications.resume_name), updated_at = now()
       RETURNING ${APP_COLUMNS}`,
      [randomUUID(), user.id, postingKey(a.url), a.url, a.title, a.company, a.status ?? null, a.filledCount ?? null, a.resumeName ?? null]);
    return { application: application(rows[0]) };
  });
  app.patch("/api/me/applications/:id", async (request, reply) => {
    const user = await account.requireUser(request, reply); if (!user) return;
    const { id } = idParam.parse(request.params);
    const parsed = appPatch.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_request", message: "Unknown status, outcome, or notes too long." });
    const current = (await db.query<AppRow>(`SELECT ${APP_COLUMNS} FROM applications WHERE id = $1 AND user_id = $2`, [id, user.id])).rows[0];
    if (!current) return reply.code(404).send(notFound);
    const p = parsed.data;
    const status = p.status ?? current.status;
    const outcome = p.outcome === undefined ? current.outcome : p.outcome;
    if (outcome && status !== "submitted") return reply.code(400).send({ error: "invalid_request", message: "Only a sent application can have an outcome." });
    const notes = p.notes === undefined ? current.notes : (p.notes?.trim() ? p.notes.replace(/\s+$/, "") : null);
    const { rows } = await db.query<AppRow>(
      `UPDATE applications SET status = $3, outcome = $4, notes = $5, title = COALESCE($6, title), company = COALESCE($7, company),
       submitted_at = CASE WHEN $3 = 'submitted' THEN COALESCE(submitted_at, now()) ELSE NULL END, updated_at = now()
       WHERE id = $1 AND user_id = $2 RETURNING ${APP_COLUMNS}`,
      [id, user.id, status, outcome, notes, p.title ?? null, p.company ?? null]);
    return { application: application(rows[0]) };
  });
  app.delete("/api/me/applications/:id", async (request, reply) => {
    const user = await account.requireUser(request, reply); if (!user) return;
    const { id } = idParam.parse(request.params);
    const { rows } = await db.query("DELETE FROM applications WHERE id = $1 AND user_id = $2 RETURNING id", [id, user.id]);
    if (!rows[0]) return reply.code(404).send(notFound);
    return { ok: true };
  });

  // ---------- import / export ----------
  app.post("/api/me/import", { bodyLimit: 5_000_000 }, async (request, reply) => {
    const user = await account.requireUser(request, reply); if (!user) return;
    const parsed = backupBody.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_request", message: "That file is not a Rezume Job Filler backup." });
    const data = parsed.data.data;
    const counts = { resumes: 0, answers: 0, applications: 0, skipped: 0 };
    const profiles: Array<{ label: string; profile: unknown; job?: { title?: string; company?: string; url?: string } }> = [];
    if (data["rezume.profile.v1"]) profiles.push({ label: "Imported profile", profile: data["rezume.profile.v1"] });
    for (const v of data["rezume.library.v1"]?.versions ?? []) if (v.profile) profiles.push({ label: v.name, profile: v.profile, job: v.job });
    let room = MAX_RESUMES - await count("resumes", user.id);
    for (const p of profiles) {
      const ok = profileSchema.safeParse(p.profile);
      if (!ok.success || room <= 0) { counts.skipped += 1; continue; }
      await insertResume(user.id, p.label || "Imported résumé", ok.data as ResumeProfile, { jobTitle: p.job?.title, jobCompany: p.job?.company, jobUrl: p.job?.url && /^https?:/i.test(p.job.url) ? p.job.url : undefined });
      counts.resumes += 1; room -= 1;
    }
    const existing = new Set((await db.query<{ question: string }>("SELECT question FROM answers WHERE user_id = $1", [user.id])).rows.map((r) => r.question.trim().toLowerCase()));
    room = MAX_ANSWERS - existing.size;
    for (const a of data["rezume.answers.v1"] ?? []) {
      const ok = answerBody.safeParse({ question: a.question.replace(/\s*\*\s*$/, "").slice(0, 200), answer: a.answer.slice(0, 4000) });
      if (!ok.success || room <= 0 || existing.has(ok.data.question.toLowerCase())) { counts.skipped += 1; continue; }
      await db.query("INSERT INTO answers (id, user_id, question, answer) VALUES ($1, $2, $3, $4)", [randomUUID(), user.id, ok.data.question, ok.data.answer]);
      existing.add(ok.data.question.toLowerCase()); counts.answers += 1; room -= 1;
    }
    for (const a of data["rezume.applications.v1"] ?? []) {
      if (!/^https?:\/\//i.test(a.url) || a.url.length > 2000) { counts.skipped += 1; continue; }
      const submitted = a.status === "submitted";
      const outcome = submitted && (OUTCOMES as readonly string[]).includes(a.outcome ?? "") ? a.outcome : null;
      const startedAt = a.startedAt && !Number.isNaN(Date.parse(a.startedAt)) ? a.startedAt : new Date().toISOString();
      const submittedAt = submitted ? (a.submittedAt && !Number.isNaN(Date.parse(a.submittedAt)) ? a.submittedAt : startedAt) : null;
      const { rows } = await db.query(
        `INSERT INTO applications (id, user_id, posting_key, url, title, company, status, outcome, notes, filled_count, resume_name, started_at, submitted_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) ON CONFLICT (user_id, posting_key) DO NOTHING RETURNING id`,
        [randomUUID(), user.id, postingKey(a.url), a.url, (a.title ?? "").slice(0, 300), (a.company ?? "").slice(0, 200), submitted ? "submitted" : "in_progress", outcome,
         a.notes?.trim() ? a.notes.slice(0, 500) : null, Math.max(0, Math.min(1000, Math.floor(a.filledCount ?? 0))), a.resumeName?.slice(0, 200) ?? null, startedAt, submittedAt]);
      if (rows[0]) counts.applications += 1; else counts.skipped += 1;
    }
    return { imported: counts };
  });

  app.get("/api/me/export", async (request, reply) => {
    const user = await account.requireUser(request, reply); if (!user) return;
    const q = async (sql: string) => (await db.query(sql, [user.id])).rows;
    reply.header("cache-control", "no-store");
    reply.header("content-disposition", `attachment; filename="rezume-account-${new Date().toISOString().slice(0, 10)}.json"`);
    return {
      app: "rezume-job-filler-account", format: 1, exportedAt: new Date().toISOString(), user,
      resumes: await q(`SELECT ${RESUME_COLUMNS} FROM resumes WHERE user_id = $1`),
      answers: await q("SELECT id, question, answer, updated_at FROM answers WHERE user_id = $1"),
      applications: await q(`SELECT ${APP_COLUMNS} FROM applications WHERE user_id = $1`),
      jobPreferences: await q("SELECT roles, locations, remote_ok, feed_resume_id FROM job_preferences WHERE user_id = $1"),
      jobSources: await q("SELECT kind, slug, added_at FROM job_sources WHERE user_id = $1"),
      jobMarks: await q("SELECT job_id, mark, at FROM job_marks WHERE user_id = $1"),
    };
  });
}
