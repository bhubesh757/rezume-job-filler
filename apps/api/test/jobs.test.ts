// Job feed (v0.10): board parsing, deterministic ranking, and the per-user feed routes with a stubbed board API.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import Fastify from "fastify";
import { connectPglite, migrate } from "../src/db/index.ts";
import { registerAccount } from "../src/account/auth.ts";
import { registerMe } from "../src/account/me.ts";
import { registerJobs } from "../src/jobs/routes.ts";
import { htmlToText, parseBoard } from "../src/jobs/boards.ts";
import { mentions, rankJobs, scoreJob } from "../src/jobs/score.ts";

const profile = JSON.parse(readFileSync(new URL("../../extension/e2e/profile.json", import.meta.url), "utf8"));
const NOW = Date.UTC(2026, 10, 22);
const daysAgo = (d: number) => new Date(NOW - d * 86_400_000).toISOString();

test("htmlToText decodes Greenhouse's double-escaped HTML and drops tags/scripts", () => {
  assert.equal(htmlToText("&lt;p&gt;Build &amp;amp; ship&lt;/p&gt;&lt;ul&gt;&lt;li&gt;React&lt;/li&gt;&lt;/ul&gt;"), "Build & ship\n• React");
  assert.equal(htmlToText("<script>alert(1)</script><b>Hi</b>&nbsp;there&#33;"), "Hi there!");
});

test("parseBoard handles each board shape and drops entries without a title or https link", () => {
  const gh = parseBoard("greenhouse", "acme-labs", { jobs: [
    { id: 1, title: "Engineer", location: { name: "Remote" }, absolute_url: "https://boards.greenhouse.io/acme/jobs/1", content: "&lt;p&gt;React&lt;/p&gt;", first_published: "2026-11-20T00:00:00Z" },
    { id: 2, title: "", absolute_url: "https://x" }, { id: 3, title: "Bad link", absolute_url: "javascript:alert(1)" },
  ] });
  assert.deepEqual(gh.map((j) => [j.externalId, j.company, j.location, j.description]), [["1", "Acme Labs", "Remote", "React"]]);
  const lever = parseBoard("lever", "plaid", [{ id: "a", text: "PM", categories: { location: "NYC" }, hostedUrl: "https://jobs.lever.co/plaid/a", descriptionPlain: "Own roadmap", createdAt: 1763600000000 }]);
  assert.equal(lever[0].postedAt?.slice(0, 4), "2025");
  const ashby = parseBoard("ashby", "notion", { jobs: [{ id: "z", title: "Designer", location: "SF", isRemote: true, jobUrl: "https://jobs.ashbyhq.com/notion/z", descriptionPlain: "Figma", publishedAt: "2026-11-01" }, { id: "y", title: "Hidden", jobUrl: "https://x", isListed: false }] });
  assert.deepEqual(ashby.map((j) => j.location), ["SF · Remote"]);
  assert.deepEqual(parseBoard("lever", "x", { not: "a list" }), []);
});

test("mentions matches whole words and tech names like C++, Node.js", () => {
  assert.ok(mentions("Experience with Node.js and C++.", "node.js"));
  assert.ok(mentions("Experience with Node.js and C++.", "C++"));
  assert.ok(!mentions("JavaScript developer", "Java"));
  assert.ok(!mentions("Reactive systems", "React"));
});

test("scoreJob is deterministic and explains itself", () => {
  const prefs = { roles: ["Frontend Engineer"], locations: ["Berlin"], remoteOk: true, skills: ["React", "TypeScript", "Go"] };
  const job = { title: "Senior Frontend Engineer", location: "Berlin or Remote", description: "React + TypeScript", postedAt: daysAgo(0) };
  const s = scoreJob(job, prefs, NOW);
  assert.deepEqual(s, { score: 3 * 2 + 6 + 3 + 2 + 3, matched: ["React", "TypeScript"], roleMatch: true, locationMatch: true });
  assert.deepEqual(scoreJob(job, prefs, NOW), s);
  assert.equal(scoreJob({ ...job, postedAt: daysAgo(40) }, prefs, NOW).score, 3 * 2 + 6 + 3 + 2);
  assert.equal(scoreJob({ ...job, location: "Berlin" }, { ...prefs, remoteOk: true }, NOW).score, 3 * 2 + 6 + 3 + 3);
});

test("rankJobs orders by score, then newer, then id", () => {
  const prefs = { roles: [], locations: [], remoteOk: false, skills: ["React"] };
  const ranked = rankJobs([
    { id: "b", title: "x", location: "", description: "", postedAt: daysAgo(50) },
    { id: "a", title: "x", location: "", description: "", postedAt: daysAgo(50) },
    { id: "c", title: "React dev", location: "", description: "", postedAt: daysAgo(50) },
    { id: "d", title: "x", location: "", description: "", postedAt: daysAgo(60) },
  ], prefs, NOW);
  assert.deepEqual(ranked.map((j) => j.id), ["c", "a", "b", "d"]);
});

test("feed routes: follow a board, ranked feed from your résumé, save/hide, isolation", async () => {
  const db = await connectPglite(); await migrate(db);
  const app = Fastify();
  const printed: string[] = [];
  const config = { publicUrl: "http://localhost:8787", secret: "s", allowedEmails: ["owner@example.test", "friend@example.test"], accessToken: "", printCodes: true, oauth: {} };
  const account = registerAccount(app, { db, config, print: (l) => printed.push(l) });
  registerMe(app, db, account);
  let calls = 0;
  const board = { jobs: [
    { id: 1, title: "Backend Engineer", location: { name: "Remote" }, absolute_url: "https://boards.greenhouse.io/acme/jobs/1", content: "Node.js and PostgreSQL", first_published: daysAgo(1) },
    { id: 2, title: "Sales Lead", location: { name: "Paris" }, absolute_url: "https://boards.greenhouse.io/acme/jobs/2", content: "Quota", first_published: daysAgo(1) },
  ] };
  const stub = (async (url: string) => {
    calls += 1;
    return url.includes("/boards/acme/") ? new Response(JSON.stringify(board), { status: 200 }) : new Response("{}", { status: 404 });
  }) as typeof fetch;
  registerJobs(app, { db, account, fetch: stub, now: () => NOW });
  await app.ready();
  const web = (cookie: string) => ({ "x-rezume-client": "web", cookie });
  async function signIn(email: string) {
    await app.inject({ method: "POST", url: "/api/account/email/start", headers: { "x-rezume-client": "web" }, payload: { email } });
    const code = printed.at(-1)!.match(/: (\d{6})/)![1];
    const v = await app.inject({ method: "POST", url: "/api/account/email/verify", headers: { "x-rezume-client": "web" }, payload: { email, code } });
    return String(v.headers["set-cookie"]).split(";")[0];
  }
  const a = await signIn("owner@example.test");
  const b = await signIn("friend@example.test");

  const bad = await app.inject({ method: "POST", url: "/api/me/job-sources", headers: web(a), payload: { kind: "greenhouse", slug: "../etc" } });
  assert.equal(bad.statusCode, 400);
  const missing = await app.inject({ method: "POST", url: "/api/me/job-sources", headers: web(a), payload: { kind: "lever", slug: "nobody" } });
  assert.equal(missing.json().sources[0].ok, false);
  assert.match(missing.json().sources[0].message, /No lever job board/);
  const added = await app.inject({ method: "POST", url: "/api/me/job-sources", headers: web(a), payload: { kind: "greenhouse", slug: "Acme" } });
  assert.equal(added.statusCode, 201);
  assert.equal(added.json().sources.find((s: { slug: string }) => s.slug === "acme").message, "2 open roles");

  const resumeId = (await app.inject({ method: "POST", url: "/api/me/resumes", headers: web(a), payload: { label: "Base", profile } })).json().resume.id;
  await app.inject({ method: "PUT", url: "/api/me/job-preferences", headers: web(a), payload: { roles: ["Backend Engineer"], locations: [], remoteOk: true, feedResumeId: resumeId } });
  const feed = (await app.inject({ url: "/api/me/jobs", headers: { cookie: a } })).json();
  assert.equal(feed.usingResume, true);
  assert.deepEqual(feed.jobs.map((j: { title: string }) => j.title), ["Backend Engineer", "Sales Lead"]);
  assert.deepEqual(feed.jobs[0].matched, ["Node.js", "PostgreSQL"]);
  assert.ok(feed.jobs[0].roleMatch);

  // B doesn't follow Acme: sees nothing, cannot mark or open A's jobs, cannot point the feed at A's résumé.
  assert.equal((await app.inject({ url: "/api/me/jobs", headers: { cookie: b } })).json().jobs.length, 0);
  const jobId = feed.jobs[1].id;
  assert.equal((await app.inject({ method: "POST", url: `/api/me/jobs/${encodeURIComponent(jobId)}/mark`, headers: web(b), payload: { mark: "saved" } })).statusCode, 404);
  assert.equal((await app.inject({ url: `/api/me/jobs/${encodeURIComponent(jobId)}`, headers: { cookie: b } })).statusCode, 404);
  assert.equal((await app.inject({ method: "PUT", url: "/api/me/job-preferences", headers: web(b), payload: { roles: [], locations: [], remoteOk: true, feedResumeId: resumeId } })).statusCode, 404);

  await app.inject({ method: "POST", url: `/api/me/jobs/${encodeURIComponent(jobId)}/mark`, headers: web(a), payload: { mark: "hidden" } });
  assert.deepEqual((await app.inject({ url: "/api/me/jobs", headers: { cookie: a } })).json().jobs.map((j: { title: string }) => j.title), ["Backend Engineer"]);
  assert.equal((await app.inject({ url: "/api/me/jobs?view=hidden", headers: { cookie: a } })).json().jobs.length, 1);
  await app.inject({ method: "POST", url: `/api/me/jobs/${encodeURIComponent(feed.jobs[0].id)}/mark`, headers: web(a), payload: { mark: "saved" } });
  assert.equal((await app.inject({ url: "/api/me/jobs?view=saved", headers: { cookie: a } })).json().jobs[0].title, "Backend Engineer");
  assert.equal((await app.inject({ url: "/api/me/jobs?q=backend", headers: { cookie: a } })).json().jobs.length, 1);

  // Boards checked within the last hour (found or not) aren't fetched again on every feed load.
  const before = calls;
  await app.inject({ url: "/api/me/jobs", headers: { cookie: a } });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(calls, before);
  const refresh = await app.inject({ method: "POST", url: "/api/me/jobs/refresh", headers: web(a) });
  assert.equal(refresh.statusCode, 202);
  assert.equal(refresh.json().refreshing, 2);
});
