import "dotenv/config";
import Fastify from "fastify";
import cors from "@fastify/cors";
import { scoreResume } from "@rezume/analysis";
import type { AtsReport, TailoringRequest } from "@rezume/contracts";
import { atsRequestSchema, tailoringRequestSchema } from "./validation.js";
import { tailorResume } from "./tailoring/service.js";
import { checkGemini, geminiModel } from "./autofill/gemini.js";
import { classifyFields, classifyRequestSchema, MAX_CLASSIFY_FIELDS } from "./autofill/classify.js";
import { DraftDisabledError, draftAnswer, draftRequestSchema } from "./autofill/draft.js";
import { aiProvider } from "./autofill/gemini.js";
import { DraftLimiter, TAILORS_PER_DAY, TAILORS_PER_MINUTE } from "./autofill/limits.js";
import { aiServiceCheck, aiServiceConfigFromEnv, aiServiceHealth, forwardClassify, forwardDraft, forwardTailor, type AiServiceConfig } from "./aiService.js";

import { accountConfigFromEnv, accountConfigProblem } from "./account/config.js";
import { registerAccount } from "./account/auth.js";
import { registerMe } from "./account/me.js";
import { registerJobs } from "./jobs/routes.js";
import { JOB_SKILLS_PATH, registerJobSkills } from "./jobs/skills.js";
import { connectPglite, connectPostgres, migrate, type Db } from "./db/index.js";
import { findWebDist, registerWeb } from "./web.js";
import { registerRules, rulesFromEnv } from "./rules/routes.js";
import { fileURLToPath } from "node:url";

import { timingSafeEqual } from "node:crypto";

// Hosting platforms (e.g. Render) provide PORT and need 0.0.0.0; local development keeps loopback only.
const port = Number.parseInt(process.env.PORT ?? process.env.API_PORT ?? "8787", 10);
const host = process.env.HOST ?? "127.0.0.1";
const isLoopback = host === "127.0.0.1" || host === "localhost" || host === "::1";
// APP_ORIGIN may list several origins separated by commas (e.g. the extension ID and a hosted web build).
const allowedOrigins = new Set((process.env.APP_ORIGIN ?? "").split(",").map((value) => value.trim()).filter(Boolean));
const configuredProvider = (process.env.AI_PROVIDER ?? "mock").toLowerCase();
const accessToken = process.env.API_ACCESS_TOKEN?.trim() ?? "";
export const ACCESS_HEADER = "x-rezume-access";

if (!isLoopback && !accessToken) {
  // Fail closed: a publicly reachable API without an access gate could spend the provider key for anyone.
  process.stderr.write("Refusing to start: API_ACCESS_TOKEN must be set when HOST is not a loopback address.\n");
  process.exit(1);
}

// Optional Python AI service (apps/ai). Unset: the TypeScript AI path below runs unchanged.
const aiServiceSetting = aiServiceConfigFromEnv();
if (aiServiceSetting && "problem" in aiServiceSetting) {
  process.stderr.write(`Refusing to start: ${aiServiceSetting.problem}\n`);
  process.exit(1);
}
const aiService: AiServiceConfig | undefined = aiServiceSetting;

// Remote rules data (GET /api/rules): RULES_PATH, else the extension's bundled rules; an invalid file stops startup.
const rulesSetting = rulesFromEnv(process.env, [
  "apps/extension/src/rules/default-rules.json",
  "../extension/src/rules/default-rules.json",
  fileURLToPath(new URL("../../extension/src/rules/default-rules.json", import.meta.url)),
]);
if (rulesSetting.problem) {
  process.stderr.write(`Refusing to start: ${rulesSetting.problem}\n`);
  process.exit(1);
}

const app = Fastify({ logger: false, bodyLimit: 750_000, disableRequestLogging: true });

await app.register(cors, {
  origin(origin, callback) {
    if (!origin) return callback(null, true);
    const isLocalDev = origin === "http://localhost:5173" || origin === "http://127.0.0.1:5173";
    callback(null, allowedOrigins.has(origin) || isLocalDev);
  },
  methods: ["GET", "POST", "OPTIONS"],
  allowedHeaders: ["content-type", ACCESS_HEADER],
  maxAge: 600,
});

function hasValidAccess(provided: unknown): boolean {
  if (!accessToken) return true;
  if (typeof provided !== "string") return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(accessToken);
  return a.length === b.length && timingSafeEqual(a, b);
}

// Only data routes are gated; health, unknown paths (404) and CORS preflights are not.
const PROTECTED_ROUTES = new Set(["/api/tailor", "/api/ats", "/api/verify", "/api/autofill/classify", "/api/autofill/draft", "/api/ai/check", JOB_SKILLS_PATH]);

// ---------- accounts, synced data, job feed, and the web app (all same-origin) ----------
const accountConfig = accountConfigFromEnv(process.env, { isLoopback, port });
let accountsReason = accountConfigProblem(accountConfig, isLoopback);
let db: Db | undefined;
if (!accountsReason) {
  try {
    if (process.env.DATABASE_URL?.trim()) db = await connectPostgres(process.env.DATABASE_URL.trim());
    else if (isLoopback) db = await connectPglite(process.env.PGLITE_DIR?.trim() || ".data/pglite"); // local development only
    else accountsReason = "DATABASE_URL is not set.";
    if (db) await migrate(db);
  } catch {
    db = undefined;
    accountsReason = "The database could not be reached.";
  }
}
if (db) {
  const account = registerAccount(app, { db, config: accountConfig });
  registerMe(app, db, account);
  registerJobs(app, { db, account });
} else {
  if (accountsReason) process.stderr.write(`Accounts are off: ${accountsReason}\n`);
  app.get("/api/account/config", async () => ({ signedIn: false, user: null, available: false, reason: "Accounts are not set up on this server yet.", methods: { email: false, accessToken: false, oauth: [] } }));
}
const webDist = findWebDist([process.env.WEB_DIST ?? "", "apps/web/dist", "../web/dist"].filter(Boolean));
if (webDist) registerWeb(app, webDist);
else app.get("/", async () => ({ service: "rezume-job-filler-api", status: "ok", health: "/api/health" }));

app.addHook("onRequest", async (request, reply) => {
  if (request.method === "OPTIONS") return;
  const path = request.url.split("?")[0].replace(/\/+$/, "") || "/";
  if (!PROTECTED_ROUTES.has(path)) return;
  if (!hasValidAccess(request.headers[ACCESS_HEADER])) {
    return reply.code(401).send({ error: "unauthorized", message: "Missing or incorrect access token. Check the API connection settings." });
  }
});

registerRules(app, rulesSetting.rules);

app.get("/api/health", async () => ({
  status: "ok",
  ...(await providerHealth()),
  accessRequired: Boolean(accessToken),
  accounts: Boolean(db),
  webApp: Boolean(webDist),
  aiService: Boolean(aiService),
  rulesVersion: rulesSetting.rules?.bundle.version ?? null,
}));

async function providerHealth(): Promise<{ provider: string; aiReady: boolean; model: string }> {
  if (aiService) return (await aiServiceHealth(aiService)) ?? { provider: configuredProvider, aiReady: false, model: "unknown" };
  return localProviderHealth();
}

const localProviderHealth = () => ({
  provider: configuredProvider,
  aiReady: configuredProvider === "mock"
    || (configuredProvider === "openai" && Boolean(process.env.OPENAI_API_KEY))
    || (configuredProvider === "gemini" && Boolean(process.env.GEMINI_API_KEY)),
  model: configuredProvider === "gemini" ? geminiModel() : configuredProvider === "openai" ? (process.env.AI_MODEL?.trim() || "gpt-4o-mini") : "mock",
});

// Protected: makes one tiny synthetic Gemini call (no user data) to prove the configured model works.
app.get("/api/ai/check", async () => (aiService ? aiServiceCheck(aiService) : checkGemini()));

// Protected by the onRequest hook; lets the extension confirm its access token without sending resume data.
app.get("/api/verify", async () => ({ status: "ok" }));

// Mock mode is local phrase matching, so only real provider calls count against the tailoring budget.
const tailorLimiter = new DraftLimiter(TAILORS_PER_MINUTE, TAILORS_PER_DAY, "tailoring request");

app.post("/api/tailor", async (request, reply) => {
  const parsed = tailoringRequestSchema.safeParse(request.body);
  if (!parsed.success) {
    return reply.code(400).send({ error: "invalid_request", message: "Check that the profile and job description match the documented request format." });
  }
  if (aiService) {
    // The AI service may call a paid provider, so forwarded requests always count against the budget.
    const allowed = tailorLimiter.take();
    if (!allowed.ok) return reply.code(429).send({ error: "rate_limited", message: allowed.message });
    const forwarded = await forwardTailor(aiService, parsed.data as TailoringRequest);
    return reply.code(forwarded.status).send(forwarded.body);
  }
  try {
    if (configuredProvider !== "mock") {
      const allowed = tailorLimiter.take();
      if (!allowed.ok) return reply.code(429).send({ error: "rate_limited", message: allowed.message });
    }
    const result = await tailorResume(parsed.data as TailoringRequest);
    return reply.send(result);
  } catch (error) {
    // Provider errors are composed by our adapters and never contain request text, so these are safe to show.
    const message = error instanceof Error && /OPENAI_API_KEY|GEMINI_API_KEY|AI_PROVIDER|AI_MODEL|Gemini|AI provider/.test(error.message)
      ? error.message
      : "The tailoring provider is unavailable. Check API configuration and try again.";
    return reply.code(503).send({ error: "provider_unavailable", message });
  }
});

app.post("/api/autofill/classify", async (request, reply) => {
  const parsed = classifyRequestSchema.safeParse(request.body);
  if (!parsed.success) return reply.code(400).send({ error: "invalid_request", message: `Send up to ${MAX_CLASSIFY_FIELDS} fields with question text only.` });
  if (aiService) {
    const forwarded = await forwardClassify(aiService, parsed.data);
    return reply.code(forwarded.status).send(forwarded.body);
  }
  try {
    return reply.send(await classifyFields(parsed.data));
  } catch (error) {
    const message = error instanceof Error && /GEMINI_API_KEY|Gemini/.test(error.message) ? error.message : "Field suggestions are unavailable right now.";
    return reply.code(503).send({ error: "provider_unavailable", message });
  }
});

const draftLimiter = new DraftLimiter();

app.post("/api/autofill/draft", async (request, reply) => {
  const parsed = draftRequestSchema.safeParse(request.body);
  if (!parsed.success) return reply.code(400).send({ error: "invalid_request", message: "Send one question (up to 300 characters) and up to 30 short profile facts." });
  if (aiService) {
    const allowed = draftLimiter.take();
    if (!allowed.ok) return reply.code(429).send({ error: "rate_limited", message: allowed.message });
    const forwarded = await forwardDraft(aiService, parsed.data);
    return reply.code(forwarded.status).send(forwarded.status === 200 ? { ...forwarded.body, remainingToday: allowed.remainingToday } : forwarded.body);
  }
  if (aiProvider() !== "gemini") {
    return reply.code(503).send({ error: "drafting_disabled", message: "AI drafting is turned off because the API is in mock mode (no AI provider configured). Answer this question yourself." });
  }
  const allowed = draftLimiter.take();
  if (!allowed.ok) return reply.code(429).send({ error: "rate_limited", message: allowed.message });
  try {
    return reply.send({ ...(await draftAnswer(parsed.data)), remainingToday: allowed.remainingToday });
  } catch (error) {
    if (error instanceof DraftDisabledError) return reply.code(503).send({ error: "drafting_disabled", message: error.message });
    const message = error instanceof Error && /GEMINI_API_KEY|Gemini/.test(error.message) ? error.message : "AI drafting is unavailable right now.";
    return reply.code(503).send({ error: "provider_unavailable", message });
  }
});

// Job skills (#1): local extraction in mock mode, otherwise an LLM whose answer is checked against the job text.
registerJobSkills(app, { aiService, hasAccess: (request) => hasValidAccess(request.headers[ACCESS_HEADER]) });

app.post("/api/ats", async (request, reply) => {
  const parsed = atsRequestSchema.safeParse(request.body);
  if (!parsed.success) {
    return reply.code(400).send({ error: "invalid_request", message: "Check that the profile and optional job description match the documented request format." });
  }
  const report: AtsReport = scoreResume(parsed.data.profile, parsed.data.jobDescription);
  return reply.send(report);
});

app.setNotFoundHandler((_request, reply) => reply.code(404).send({ error: "not_found", message: "No API route exists at this path." }));
app.setErrorHandler((error, _request, reply) => {
  // Never include request bodies or provider text in logs or error responses.
  const status = (error as { statusCode?: unknown }).statusCode;
  if (status === 413) return reply.code(413).send({ error: "payload_too_large", message: "The request body is too large." });
  if (typeof status === "number" && status >= 400 && status < 500) {
    return reply.code(400).send({ error: "invalid_request", message: "The request body is missing or is not valid JSON." });
  }
  reply.code(500).send({ error: "internal_error", message: "The API could not complete this request." });
});

try {
  await app.listen({ host, port: Number.isFinite(port) ? port : 8787 });
} catch {
  process.exitCode = 1;
}
