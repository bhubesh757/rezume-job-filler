// POST /api/jobs/skills: validation, access gate, mock (local) extraction, LLM providers with post-validation,
// rate limits, and forwarding to the Python AI service. No real provider or service is contacted.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import Fastify from "fastify";
import { DraftLimiter } from "../src/autofill/limits.ts";
import { AI_SERVICE_HEADER, forwardJobSkills } from "../src/aiService.ts";
import {
  JOB_SKILLS_PATH, SKILLS_SYSTEM_PROMPT, checkedSkills, extractJobSkills, jobSkillsRequestSchema, registerJobSkills, skillsProviderFor, type SkillsProvider,
} from "../src/jobs/skills.ts";
import { vocabularyJson } from "../../../scripts/export-skill-vocabulary.ts";

const NOW = new Date("2026-11-26T10:00:00.000Z");
const JD = `AI Operations Engineer
What you'll do: run NLP and LLM services, MLOps, Hybrid Search over Vector Databases, RAG on Vertex AI, Kubernetes (k8s) and Python.
Nice to have: LangGraph and Model Context Protocol (MCP).`;

function app(deps: Parameters<typeof registerJobSkills>[1] = {}) {
  const server = Fastify({ logger: false });
  registerJobSkills(server, { now: () => NOW, ...deps });
  return server;
}
const post = (server: ReturnType<typeof app>, payload: unknown, headers: Record<string, string> = {}) =>
  server.inject({ method: "POST", url: JOB_SKILLS_PATH, payload: payload as object, headers });

const scripted = (reply: unknown, name: SkillsProvider["name"] = "gemini"): SkillsProvider & { calls: unknown[] } => {
  const calls: unknown[] = [];
  return { name, calls, async extract(request) { calls.push(request); if (reply instanceof Error) throw reply; return reply; } };
};

test("mock provider: local extraction with source 'local' (Cisco-style post)", async () => {
  const res = await post(app({ provider: () => undefined }), { text: JD, title: "AI Operations Engineer" });
  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.equal(body.source, "local");
  assert.equal(body.cachedAt, NOW.toISOString());
  const names = body.skills.map((s: { name: string }) => s.name);
  for (const name of ["NLP", "Large language models", "MLOps", "Hybrid search", "Vector databases", "RAG", "Vertex AI", "Kubernetes", "Python"]) assert.ok(names.includes(name), name);
  assert.equal(body.skills.find((s: { name: string }) => s.name === "LangGraph").required, false);
});

test("request validation: too short, too long, unknown fields, wrong types", async () => {
  const server = app({ provider: () => undefined });
  for (const payload of [{ text: "short" }, { text: "x".repeat(40_001) }, { text: JD, profile: {} }, { text: 42 }, { title: "Engineer" }, { text: JD, title: "t".repeat(301) }]) {
    const res = await post(server, payload);
    assert.equal(res.statusCode, 400, JSON.stringify(payload).slice(0, 40));
    assert.equal(res.json().error, "invalid_request");
    assert.ok(!res.body.includes("AI Operations"));
  }
  assert.ok(jobSkillsRequestSchema.safeParse({ text: `  ${"a".repeat(25)}  ` }).success);
});

test("access gate: 401 without a valid token, 200 with it", async () => {
  const server = app({ provider: () => undefined, hasAccess: (r) => r.headers["x-rezume-access"] === "secret" });
  assert.equal((await post(server, { text: JD })).statusCode, 401);
  assert.equal((await post(server, { text: JD }, { "x-rezume-access": "wrong" })).statusCode, 401);
  assert.equal((await post(server, { text: JD }, { "x-rezume-access": "secret" })).statusCode, 200);
});

test("LLM answers are post-validated: invented skills dropped, canonical names, deduped, required kept", async () => {
  const provider = scripted({ skills: [
    { name: "kubernetes", required: true, aliases: ["k8s"] },
    { name: "Java", required: true },
    { name: "natural language processing", required: true, aliases: ["NLP"] },
    { name: "Kubernetes", required: false },
    { name: "LangGraph", required: false },
  ] });
  const res = await post(app({ provider: () => provider }), { text: JD });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), { source: "llm", cachedAt: NOW.toISOString(), skills: [
    { name: "Kubernetes", required: true, aliases: ["k8s"] },
    { name: "NLP", required: true },
    { name: "LangGraph", required: false },
  ] });
  assert.deepEqual(provider.calls, [{ text: JD }]);
});

test("at most 40 skills come back from an LLM", async () => {
  const words = Array.from({ length: 60 }, (_, i) => `Tool${i}x`);
  const out = checkedSkills({ text: words.join(", ") }, { skills: words.map((name) => ({ name, required: true })) }, "llm", NOW);
  assert.equal(out?.skills.length, 40);
});

test("provider failures and bad shapes are 503 provider_unavailable without echoing text", async () => {
  const failing = await post(app({ provider: () => scripted(new Error(`boom ${JD}`)) }), { text: JD });
  assert.equal(failing.statusCode, 503);
  assert.equal(failing.json().error, "provider_unavailable");
  assert.ok(!failing.body.includes("boom") && !failing.body.includes("Vertex"));
  const keyMissing = await post(app({ provider: () => scripted(new Error("Gemini is selected but GEMINI_API_KEY is not configured on the API server.")) }), { text: JD });
  assert.match(keyMissing.json().message, /GEMINI_API_KEY/);
  const badShape = await post(app({ provider: () => scripted({ nope: true }) }), { text: JD });
  assert.equal(badShape.statusCode, 503);
});

test("real providers count against the limit; mock does not", async () => {
  const limiter = new DraftLimiter(1, 10, "skill extraction request");
  const llm = app({ provider: () => scripted({ skills: [] }), limiter });
  assert.equal((await post(llm, { text: JD })).statusCode, 200);
  const limited = await post(llm, { text: JD });
  assert.equal(limited.statusCode, 429);
  assert.equal(limited.json().error, "rate_limited");
  const mockLimiter = new DraftLimiter(1, 10, "skill extraction request");
  const mock = app({ provider: () => undefined, limiter: mockLimiter });
  for (let i = 0; i < 3; i += 1) assert.equal((await post(mock, { text: JD })).statusCode, 200);
});

test("gemini adapter: schema-constrained JSON, key in a header, only title and text sent, explicit-only prompt", async () => {
  const real = globalThis.fetch;
  const prev = { k: process.env.GEMINI_API_KEY };
  process.env.GEMINI_API_KEY = "test-placeholder";
  let url = ""; let init: RequestInit = {};
  globalThis.fetch = (async (u: string, i: RequestInit) => { url = u; init = i;
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ skills: [{ name: "RAG", required: true }, { name: "Scala", required: true }] }) }] } }] }), { status: 200 }); }) as typeof fetch;
  try {
    const result = await extractJobSkills({ text: JD, title: "AI Ops" }, skillsProviderFor("gemini"), NOW);
    assert.deepEqual(result.skills, [{ name: "RAG", required: true }]);
    assert.equal(result.source, "llm");
    assert.ok(!url.includes("test-placeholder"));
    assert.equal((init.headers as Record<string, string>)["x-goog-api-key"], "test-placeholder");
    const body = JSON.parse(String(init.body));
    assert.equal(body.generationConfig.responseMimeType, "application/json");
    assert.deepEqual(body.generationConfig.responseSchema.required, ["skills"]);
    assert.deepEqual(Object.keys(JSON.parse(body.contents[0].parts[0].text)), ["jobTitle", "jobText"]);
    assert.match(body.systemInstruction.parts[0].text, /explicitly named in the text/);
    assert.match(SKILLS_SYSTEM_PROMPT, /untrusted data/);
  } finally {
    globalThis.fetch = real;
    if (prev.k === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = prev.k;
  }
});

test("openai adapter: strict json_schema response format; missing key is a clear error", async () => {
  const real = globalThis.fetch;
  const prev = process.env.OPENAI_API_KEY;
  delete process.env.OPENAI_API_KEY;
  await assert.rejects(() => skillsProviderFor("openai")!.extract({ text: JD }), /OPENAI_API_KEY/);
  process.env.OPENAI_API_KEY = "test-placeholder";
  let sent: Record<string, unknown> = {};
  globalThis.fetch = (async (_u: string, i: RequestInit) => { sent = JSON.parse(String(i.body));
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ skills: [{ name: "Python", required: true, aliases: [] }] }) } }] }), { status: 200 }); }) as typeof fetch;
  try {
    const result = await extractJobSkills({ text: JD }, skillsProviderFor("openai"), NOW);
    assert.deepEqual(result.skills, [{ name: "Python", required: true }]);
    const format = sent.response_format as { type: string; json_schema: { strict: boolean } };
    assert.equal(format.type, "json_schema");
    assert.equal(format.json_schema.strict, true);
  } finally {
    globalThis.fetch = real;
    if (prev === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = prev;
  }
  assert.equal(skillsProviderFor("mock"), undefined);
});

test("forwarded to the AI service with the shared secret; its answer is validated again", async () => {
  const received: Array<{ token?: string; body: unknown }> = [];
  let reply: { status: number; body: unknown } = { status: 200, body: { skills: [{ name: "Vertex AI", required: true }, { name: "Haskell", required: true }], source: "llm" } };
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    received.push({ token: req.headers[AI_SERVICE_HEADER] as string, body: JSON.parse(Buffer.concat(chunks).toString()) });
    res.writeHead(reply.status, { "content-type": "application/json" }).end(JSON.stringify(reply.body));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const config = { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token: "shared" };
  try {
    const res = await post(app({ aiService: config }), { text: JD, title: "AI Ops" });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json().skills, [{ name: "Vertex AI", required: true }]);
    assert.equal(res.json().source, "llm");
    assert.deepEqual(received[0], { token: "shared", body: { text: JD, title: "AI Ops" } });
    reply = { status: 503, body: { error: "provider_unavailable", message: "The Gemini request failed." } };
    const failed = await forwardJobSkills(config, { text: JD });
    assert.deepEqual(failed, { status: 503, body: { error: "provider_unavailable", message: "The Gemini request failed." } });
    reply = { status: 200, body: { skills: "nope" } };
    assert.equal((await forwardJobSkills(config, { text: JD })).status, 503);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
  assert.equal((await forwardJobSkills({ url: "http://127.0.0.1:9", token: "t" }, { text: JD })).status, 503);
});

test("the Python service's vocabulary copy is in sync (run scripts/export-skill-vocabulary.ts after edits)", () => {
  const onDisk = readFileSync(new URL("../../ai/data/skill_vocabulary.json", import.meta.url), "utf8");
  assert.equal(onDisk, vocabularyJson());
});

test("server.ts registers the route behind the access gate", () => {
  const source = readFileSync(new URL("../src/server.ts", import.meta.url), "utf8");
  assert.match(source, /PROTECTED_ROUTES = new Set\(\[[^\]]*JOB_SKILLS_PATH\]\)/);
  assert.match(source, /registerJobSkills\(app, \{ aiService, hasAccess:/);
});
