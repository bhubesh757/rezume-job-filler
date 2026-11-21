// Hosted accounts (v0.10): sign-in, request-origin checks, per-user isolation, versioned résumés, tailoring
// safety, applications, import/export, account deletion. Runs against PGlite (in-process Postgres).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import Fastify from "fastify";
import { connectPglite, migrate } from "../src/db/index.ts";
import { registerAccount, SESSION_COOKIE } from "../src/account/auth.ts";
import { registerMe } from "../src/account/me.ts";
import { registerJobs } from "../src/jobs/routes.ts";
import type { AccountConfig } from "../src/account/config.ts";

const profile = JSON.parse(readFileSync(new URL("../../extension/e2e/profile.json", import.meta.url), "utf8"));
const JOB = "We are hiring a Senior Engineer to build React and TypeScript apps with PostgreSQL. Docker experience helps.";

async function setup(over: Partial<AccountConfig> = {}) {
  delete process.env.AI_PROVIDER; // mock tailoring provider
  const db = await connectPglite();
  await migrate(db);
  const app = Fastify();
  const printed: string[] = [];
  const config: AccountConfig = { publicUrl: "http://localhost:8787", secret: "test-secret", allowedEmails: ["owner@example.test", "friend@example.test"], accessToken: "tok-123", printCodes: true, oauth: {}, ...over };
  const account = registerAccount(app, { db, config, print: (l) => printed.push(l) });
  registerMe(app, db, account);
  registerJobs(app, { db, account, fetch: (async () => new Response("{}", { status: 404 })) as typeof fetch });
  await app.ready();
  const web = (cookie?: string) => ({ "x-rezume-client": "web", ...(cookie ? { cookie } : {}) });
  async function signIn(email: string): Promise<string> {
    const start = await app.inject({ method: "POST", url: "/api/account/email/start", headers: web(), payload: { email } });
    assert.equal(start.statusCode, 200, start.body);
    const code = printed.at(-1)?.match(/: (\d{6})/)?.[1];
    assert.ok(code, "code printed");
    const verify = await app.inject({ method: "POST", url: "/api/account/email/verify", headers: web(), payload: { email, code } });
    assert.equal(verify.statusCode, 200, verify.body);
    const set = String(verify.headers["set-cookie"]);
    assert.match(set, /HttpOnly/); assert.match(set, /SameSite=Lax/);
    return set.split(";")[0];
  }
  return { app, db, printed, web, signIn };
}

test("email sign-in: code → session cookie → /api/me; sign-out ends it", async () => {
  const { app, web, signIn } = await setup();
  const cookie = await signIn("Owner@Example.test");
  assert.match(cookie, new RegExp(`^${SESSION_COOKIE}=`));
  const me = await app.inject({ url: "/api/me", headers: { cookie } });
  assert.equal(me.statusCode, 200);
  assert.equal(me.json().user.email, "owner@example.test");
  const cfg = await app.inject({ url: "/api/account/config", headers: { cookie } });
  assert.equal(cfg.json().signedIn, true);
  await app.inject({ method: "POST", url: "/api/account/sign-out", headers: web(cookie) });
  assert.equal((await app.inject({ url: "/api/me", headers: { cookie } })).statusCode, 401);
});

test("addresses not on the allow-list get the same answer but no code, and cannot verify", async () => {
  const { app, printed, web } = await setup();
  const res = await app.inject({ method: "POST", url: "/api/account/email/start", headers: web(), payload: { email: "stranger@example.test" } });
  assert.equal(res.statusCode, 200);
  assert.match(res.json().message, /If stranger@example.test can sign in/);
  assert.equal(printed.length, 0);
  const verify = await app.inject({ method: "POST", url: "/api/account/email/verify", headers: web(), payload: { email: "stranger@example.test", code: "123456" } });
  assert.equal(verify.statusCode, 400);
});

test("a code locks after 5 wrong tries, even if the right code comes next", async () => {
  const { app, printed, web } = await setup();
  await app.inject({ method: "POST", url: "/api/account/email/start", headers: web(), payload: { email: "owner@example.test" } });
  const code = printed.at(-1)!.match(/: (\d{6})/)![1];
  const wrong = code === "000000" ? "111111" : "000000";
  for (let i = 0; i < 5; i++) assert.equal((await app.inject({ method: "POST", url: "/api/account/email/verify", headers: web(), payload: { email: "owner@example.test", code: wrong } })).statusCode, 400);
  assert.equal((await app.inject({ method: "POST", url: "/api/account/email/verify", headers: web(), payload: { email: "owner@example.test", code } })).statusCode, 400);
});

test("requests without the web-app header or from another origin are refused (CSRF)", async () => {
  const { app, signIn } = await setup();
  const cookie = await signIn("owner@example.test");
  const noHeader = await app.inject({ method: "POST", url: "/api/me/answers", headers: { cookie }, payload: { question: "Q", answer: "A" } });
  assert.equal(noHeader.statusCode, 403);
  const foreign = await app.inject({ method: "POST", url: "/api/me/answers", headers: { cookie, "x-rezume-client": "web", origin: "https://evil.example" }, payload: { question: "Q", answer: "A" } });
  assert.equal(foreign.statusCode, 403);
  const login = await app.inject({ method: "POST", url: "/api/account/token", headers: { origin: "https://evil.example", "x-rezume-client": "web" }, payload: { accessToken: "tok-123" } });
  assert.equal(login.statusCode, 403);
  const own = await app.inject({ method: "POST", url: "/api/me/answers", headers: { cookie, "x-rezume-client": "web", origin: "http://localhost:8787" }, payload: { question: "Q", answer: "A" } });
  assert.equal(own.statusCode, 201);
});

test("access-token sign-in signs in as the owner; a wrong token is refused", async () => {
  const { app, web } = await setup();
  assert.equal((await app.inject({ method: "POST", url: "/api/account/token", headers: web(), payload: { accessToken: "nope" } })).statusCode, 401);
  const ok = await app.inject({ method: "POST", url: "/api/account/token", headers: web(), payload: { accessToken: "tok-123" } });
  assert.equal(ok.statusCode, 200);
  const cookie = String(ok.headers["set-cookie"]).split(";")[0];
  assert.equal((await app.inject({ url: "/api/me", headers: { cookie } })).json().user.email, "owner@example.test");
});

test("signed-out calls get 401 signed_out", async () => {
  const { app } = await setup();
  const res = await app.inject({ url: "/api/me/resumes" });
  assert.equal(res.statusCode, 401);
  assert.equal(res.json().error, "signed_out");
});

test("résumés: create, read, versioned update with 409 on a stale version, and per-user isolation", async () => {
  const { app, web, signIn } = await setup();
  const a = await signIn("owner@example.test");
  const b = await signIn("friend@example.test");
  const created = await app.inject({ method: "POST", url: "/api/me/resumes", headers: web(a), payload: { label: "Base", profile } });
  assert.equal(created.statusCode, 201, created.body);
  const id = created.json().resume.id;
  const v1 = await app.inject({ method: "PUT", url: `/api/me/resumes/${id}`, headers: web(a), payload: { version: 1, label: "Base v2" } });
  assert.equal(v1.json().resume.version, 2);
  const stale = await app.inject({ method: "PUT", url: `/api/me/resumes/${id}`, headers: web(a), payload: { version: 1, label: "Lost update" } });
  assert.equal(stale.statusCode, 409);
  assert.deepEqual([stale.json().error, stale.json().currentVersion], ["stale", 2]);
  // Another user sees nothing and can change nothing.
  assert.equal((await app.inject({ url: `/api/me/resumes/${id}`, headers: { cookie: b } })).statusCode, 404);
  assert.equal((await app.inject({ method: "PUT", url: `/api/me/resumes/${id}`, headers: web(b), payload: { version: 2, label: "x" } })).statusCode, 404);
  assert.equal((await app.inject({ method: "DELETE", url: `/api/me/resumes/${id}`, headers: web(b) })).statusCode, 404);
  assert.equal((await app.inject({ url: "/api/me/resumes", headers: { cookie: b } })).json().resumes.length, 0);
  assert.equal((await app.inject({ url: `/api/me/resumes/${id}`, headers: { cookie: a } })).json().resume.label, "Base v2");
});

test("tailoring: a stored run is applied by id; blocked suggestions and foreign runs are refused", async () => {
  const { app, db, web, signIn } = await setup();
  const a = await signIn("owner@example.test");
  const b = await signIn("friend@example.test");
  const id = (await app.inject({ method: "POST", url: "/api/me/resumes", headers: web(a), payload: { label: "Base", profile } })).json().resume.id;
  const link = await app.inject({ method: "POST", url: `/api/me/resumes/${id}/tailor`, headers: web(a), payload: { jobDescription: "https://jobs.example.test/123" } });
  assert.equal(link.json().error, "posting_is_link");
  const run = await app.inject({ method: "POST", url: `/api/me/resumes/${id}/tailor`, headers: web(a), payload: { jobDescription: JOB, jobTitle: "Senior Engineer" } });
  assert.equal(run.statusCode, 200, run.body);
  const { runId, suggestions } = run.json();
  assert.ok(suggestions.length >= 1);
  const ok = suggestions.filter((s: { status: string }) => s.status === "needs_review");
  assert.ok(ok.length >= 1, "mock provider produced a reviewable suggestion");
  // B cannot use A's run on A's résumé.
  assert.equal((await app.inject({ method: "POST", url: `/api/me/resumes/${id}/tailored`, headers: web(b), payload: { runId, acceptedIds: [ok[0].id] } })).statusCode, 404);
  const saved = await app.inject({ method: "POST", url: `/api/me/resumes/${id}/tailored`, headers: web(a), payload: { runId, acceptedIds: [ok[0].id], jobCompany: "Acme" } });
  assert.equal(saved.statusCode, 201, saved.body);
  assert.equal(saved.json().resume.tailoredFrom, id);
  assert.match(saved.json().resume.label, /Senior Engineer at Acme/);
  // A suggestion marked blocked in the stored run can never be saved.
  const blocked = { ...ok[0], id: "blocked-1", status: "blocked", validationIssues: ["adds a claim"] };
  await db.query("UPDATE tailor_runs SET suggestions = $2::jsonb WHERE id = $1", [runId, JSON.stringify([...suggestions, blocked])]);
  const refused = await app.inject({ method: "POST", url: `/api/me/resumes/${id}/tailored`, headers: web(a), payload: { runId, acceptedIds: ["blocked-1"] } });
  assert.equal(refused.statusCode, 422);
  const unknown = await app.inject({ method: "POST", url: `/api/me/resumes/${id}/tailored`, headers: web(a), payload: { runId, acceptedIds: ["made-up"] } });
  assert.equal(unknown.statusCode, 400);
  // Editing the base after tailoring makes the run stale.
  await app.inject({ method: "PUT", url: `/api/me/resumes/${id}`, headers: web(a), payload: { version: 1, label: "Changed" } });
  assert.equal((await app.inject({ method: "POST", url: `/api/me/resumes/${id}/tailored`, headers: web(a), payload: { runId, acceptedIds: [ok[0].id] } })).statusCode, 409);
});

test("applications: upsert by posting, outcome only after sent, notes; isolation", async () => {
  const { app, web, signIn } = await setup();
  const a = await signIn("owner@example.test");
  const b = await signIn("friend@example.test");
  const first = await app.inject({ method: "POST", url: "/api/me/applications", headers: web(a), payload: { url: "https://jobs.example.test/req-1?utm=x", title: "Engineer", company: "Acme", filledCount: 5 } });
  const again = await app.inject({ method: "POST", url: "/api/me/applications", headers: web(a), payload: { url: "https://jobs.example.test/req-1", filledCount: 3 } });
  assert.equal(first.json().application.id, again.json().application.id);
  assert.equal(again.json().application.filledCount, 5);
  assert.equal(again.json().application.title, "Engineer");
  const id = first.json().application.id;
  assert.equal((await app.inject({ method: "PATCH", url: `/api/me/applications/${id}`, headers: web(a), payload: { outcome: "offer" } })).statusCode, 400);
  const sent = await app.inject({ method: "PATCH", url: `/api/me/applications/${id}`, headers: web(a), payload: { status: "submitted", outcome: "interviewing", notes: "Call Friday  " } });
  assert.equal(sent.statusCode, 200, sent.body);
  assert.deepEqual([sent.json().application.outcome, sent.json().application.notes], ["interviewing", "Call Friday"]);
  assert.ok(sent.json().application.submittedAt);
  assert.equal((await app.inject({ method: "PATCH", url: `/api/me/applications/${id}`, headers: web(b), payload: { notes: "x" } })).statusCode, 404);
  assert.equal((await app.inject({ method: "PATCH", url: `/api/me/applications/${id}`, headers: web(a), payload: { outcome: "hired" } })).statusCode, 400);
});

test("import an extension backup, export, then delete the account and everything in it", async () => {
  const { app, db, web, signIn } = await setup();
  const a = await signIn("owner@example.test");
  const backup = {
    app: "rezume-job-filler", format: 1, exportedAt: "2026-11-22T00:00:00.000Z",
    data: {
      "rezume.profile.v1": profile,
      "rezume.answers.v1": [{ id: "x", question: "Notice period *", answer: "Two weeks", updatedAt: "", uses: 1 }, { question: "", answer: "dropped" }],
      "rezume.applications.v1": [{ url: "https://jobs.example.test/1", title: "Role", company: "Co", status: "submitted", outcome: "offer", filledCount: 7, startedAt: "2026-11-01T00:00:00Z" }, { url: "javascript:alert(1)" }],
      "rezume.library.v1": { schemaVersion: 1, versions: [{ name: "Tailored for Co", profile, job: { title: "Role", company: "Co", url: "https://jobs.example.test/1" } }, { name: "Upload without parse" }] },
    },
  };
  const res = await app.inject({ method: "POST", url: "/api/me/import", headers: web(a), payload: backup });
  assert.equal(res.statusCode, 200, res.body);
  assert.deepEqual(res.json().imported, { resumes: 2, answers: 1, applications: 1, skipped: 2 });
  const answers = (await app.inject({ url: "/api/me/answers", headers: { cookie: a } })).json().answers;
  assert.equal(answers[0].question, "Notice period");
  const exp = await app.inject({ url: "/api/me/export", headers: { cookie: a } });
  assert.equal(exp.json().resumes.length, 2);
  assert.equal(exp.json().applications[0].outcome, "offer");
  const del = await app.inject({ method: "DELETE", url: "/api/me", headers: web(a) });
  assert.equal(del.statusCode, 200);
  for (const table of ["users", "sessions", "resumes", "answers", "applications"]) {
    assert.equal(Number((await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE ${table === "users" ? "email" : "true"} ${table === "users" ? "= 'owner@example.test'" : ""}`)).rows[0].n), 0, table);
  }
  assert.equal((await app.inject({ url: "/api/me", headers: { cookie: a } })).statusCode, 401);
});

test("accounts reject an unsafe configuration", async () => {
  const { accountConfigProblem } = await import("../src/account/config.ts");
  const base: AccountConfig = { publicUrl: "https://rezume.example.test", secret: "s", allowedEmails: ["a@example.test"], accessToken: "", printCodes: false, oauth: {} };
  assert.equal(accountConfigProblem(base, false), undefined);
  assert.match(accountConfigProblem({ ...base, allowedEmails: [] }, false)!, /ALLOWED_EMAILS/);
  assert.match(accountConfigProblem({ ...base, secret: "" }, false)!, /SESSION_SECRET/);
  assert.match(accountConfigProblem({ ...base, publicUrl: "http://rezume.example.test" }, false)!, /https/);
});
