import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { createSampleProfile } from "../../extension/src/features/resume/storage.ts";
import { AI_SERVICE_HEADER, aiServiceCheck, aiServiceConfigFromEnv, aiServiceHealth, forwardClassify, forwardDraft, forwardTailor, type AiServiceConfig } from "../src/aiService.ts";
import { classifyRequestSchema } from "../src/autofill/classify.ts";
import { draftRequestSchema } from "../src/autofill/draft.ts";

// A stand-in for the Python AI service on loopback: checks the shared secret, records what it received, and replies
// with whatever each test scripts. No real AI service or provider is contacted.
type Reply = { status: number; body: unknown; delayMs?: number; raw?: string };
interface Stub { config: AiServiceConfig; received: Array<{ path: string; token?: string; body: unknown }>; reply: (path: string) => Reply; close(): Promise<void> }

async function startStub(token = "shared-test-token"): Promise<Stub> {
  const stub = { received: [], reply: () => ({ status: 500, body: {} }) } as unknown as Stub;
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const path = req.url ?? "/";
    const provided = req.headers[AI_SERVICE_HEADER] as string | undefined;
    stub.received.push({ path, token: provided, body: chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined });
    if (path !== "/health" && provided !== token) {
      res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ error: "unauthorized", message: "Missing or incorrect AI service token." }));
      return;
    }
    const r = stub.reply(path);
    if (r.delayMs) await new Promise((resolve) => setTimeout(resolve, r.delayMs));
    res.writeHead(r.status, { "content-type": "application/json" }).end(r.raw ?? JSON.stringify(r.body));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  stub.config = { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token };
  stub.close = () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); });
  return stub;
}

const classifyRequest = classifyRequestSchema.parse({ fields: [
  { id: "a", question: "Current job title", kind: "text" },
  { id: "b", question: "Why us?", kind: "textarea" },
] });
const draftRequest = draftRequestSchema.parse({ question: "Why do you want to work here?", facts: [{ id: "s1", text: "Skill: Figma" }], maxLength: 200 });

test("config: unset means the TypeScript path; unsafe settings are refused", () => {
  assert.equal(aiServiceConfigFromEnv({}), undefined);
  assert.deepEqual(aiServiceConfigFromEnv({ AI_SERVICE_URL: "http://127.0.0.1:8790/", AI_SERVICE_TOKEN: "" }), { url: "http://127.0.0.1:8790", token: "" });
  assert.ok("problem" in (aiServiceConfigFromEnv({ AI_SERVICE_URL: "https://rezume-ai.onrender.com" }) as object));
  assert.ok("problem" in (aiServiceConfigFromEnv({ AI_SERVICE_URL: "ftp://x", AI_SERVICE_TOKEN: "t" }) as object));
  assert.deepEqual(aiServiceConfigFromEnv({ AI_SERVICE_URL: "https://rezume-ai.onrender.com", AI_SERVICE_TOKEN: " t " }), { url: "https://rezume-ai.onrender.com", token: "t" });
  assert.deepEqual(aiServiceConfigFromEnv({ AI_SERVICE_URL: "rezume-ai:10000", AI_SERVICE_TOKEN: "t" }), { url: "http://rezume-ai:10000", token: "t" });
});

test("classify is forwarded with the shared secret and re-sanitised", async () => {
  const stub = await startStub();
  try {
    stub.reply = () => ({ status: 200, body: { provider: "ml", mappings: [
      { id: "a", key: "currentTitle", confidence: 0.99, reason: "Question wording looks like your current job title" },
      { id: "b", key: "email", confidence: 0.8 },          // textarea may not map to email
      { id: "zzz", key: "email", confidence: 0.8 },        // unknown id
    ] } });
    const out = await forwardClassify(stub.config, classifyRequest);
    assert.equal(out.status, 200);
    assert.deepEqual(out.body, { provider: "ml", mappings: [{ id: "a", key: "currentTitle", confidence: 0.85, reason: "Question wording looks like your current job title" }] });
    assert.equal(stub.received[0].path, "/classify");
    assert.equal(stub.received[0].token, "shared-test-token");
    assert.deepEqual(stub.received[0].body, classifyRequest);
  } finally { await stub.close(); }
});

test("draft is forwarded; answer is scrubbed and fact ids filtered", async () => {
  const stub = await startStub();
  try {
    stub.reply = () => ({ status: 200, body: { provider: "gemini", answer: "I use Figma daily. Mail me at a@b.co.", usedFactIds: ["s1", "ghost"], warnings: ["Check it."] } });
    const out = await forwardDraft(stub.config, draftRequest);
    assert.equal(out.status, 200);
    assert.equal(out.body.answer, "I use Figma daily. Mail me at [removed].");
    assert.deepEqual(out.body.usedFactIds, ["s1"]);
    assert.deepEqual(out.body.warnings, ["Check it."]);
    assert.deepEqual(Object.keys(stub.received[0].body as object).sort(), ["facts", "maxLength", "question"]);
  } finally { await stub.close(); }
});

test("tailor is forwarded and Node's provenance rules run again (can only block more)", async () => {
  const stub = await startStub();
  const profile = createSampleProfile();
  const skill = profile.skills[0];
  try {
    stub.reply = () => ({ status: 200, body: { requestId: "r-1", limitations: ["AI output is untrusted."], suggestions: [
      // The (hypothetically compromised) service claims this is fine; Node blocks the invented PhD.
      { id: "ai-1", section: "skills", originalText: skill.name, proposedText: `${skill.name}, PhD from Stanford University`, sourceFactIds: [skill.id], matchedRequirements: [skill.name], rationale: "r", confidence: "high", status: "needs_review", validationIssues: [] },
      // The service blocked this one; Node keeps it blocked.
      { id: "ai-2", section: "skills", originalText: skill.name, proposedText: skill.name, sourceFactIds: [skill.id], matchedRequirements: [skill.name], rationale: "r", confidence: "low", status: "blocked", validationIssues: ["Python-side issue."] },
    ] } });
    const out = await forwardTailor(stub.config, { profile, jobDescription: `We need ${skill.name} for this role, plus a PhD.` });
    assert.equal(out.status, 200);
    const suggestions = out.body.suggestions as Array<{ status: string; validationIssues: string[] }>;
    assert.equal(suggestions[0].status, "blocked");
    assert.match(suggestions[0].validationIssues.join(" "), /degree|proper-name/);
    assert.equal(suggestions[1].status, "blocked");
    assert.deepEqual(suggestions[1].validationIssues, ["Python-side issue."]);
    assert.ok((out.body.limitations as string[]).some((l) => /failed provenance checks/.test(l)));
    assert.equal(out.body.requestId, "r-1");
  } finally { await stub.close(); }
});

test("errors map to today's error JSON", async () => {
  const stub = await startStub();
  try {
    stub.reply = () => ({ status: 429, body: { error: "rate_limited", message: "Slow down." } });
    assert.deepEqual(await forwardDraft(stub.config, draftRequest), { status: 429, body: { error: "rate_limited", message: "Slow down." } });

    stub.reply = () => ({ status: 503, body: { error: "provider_unavailable", message: "The Gemini request failed." } });
    assert.deepEqual(await forwardClassify(stub.config, classifyRequest), { status: 503, body: { error: "provider_unavailable", message: "The Gemini request failed." } });

    stub.reply = () => ({ status: 500, body: { error: "internal_error", message: "Traceback: secret stuff" } });
    assert.deepEqual(await forwardClassify(stub.config, classifyRequest), { status: 503, body: { error: "provider_unavailable", message: "Field suggestions are unavailable right now." } });

    stub.reply = () => ({ status: 200, body: null, raw: "<html>not json</html>" });
    assert.equal((await forwardTailor(stub.config, { profile: createSampleProfile(), jobDescription: "A job description long enough." })).status, 503);

    const wrongToken = await forwardDraft({ ...stub.config, token: "wrong" }, draftRequest);
    assert.equal(wrongToken.status, 503);
    assert.match(String(wrongToken.body.message), /AI_SERVICE_TOKEN/);
  } finally { await stub.close(); }
});

test("timeouts and unreachable services are 503 provider_unavailable", async () => {
  const unreachable = await forwardDraft({ url: "http://127.0.0.1:9", token: "t" }, draftRequest);
  assert.deepEqual(unreachable, { status: 503, body: { error: "provider_unavailable", message: "AI drafting is unavailable right now." } });
});

test("health and live check come from the AI service", async () => {
  const stub = await startStub();
  try {
    stub.reply = (path) => path === "/health"
      ? { status: 200, body: { status: "ok", provider: "gemini", aiReady: true, model: "gemini-flash-lite-latest" } }
      : { status: 200, body: { provider: "gemini", model: "gemini-flash-lite-latest", ok: true, latencyMs: 12, message: "Gemini answered correctly." } };
    assert.deepEqual(await aiServiceHealth(stub.config), { provider: "gemini", aiReady: true, model: "gemini-flash-lite-latest" });
    const check = await aiServiceCheck(stub.config);
    assert.equal(check.ok, true);
    assert.equal(check.latencyMs, 12);
    assert.equal(stub.received[1].token, "shared-test-token");
  } finally { await stub.close(); }
  assert.equal(await aiServiceHealth({ url: "http://127.0.0.1:9", token: "t" }), undefined);
});
