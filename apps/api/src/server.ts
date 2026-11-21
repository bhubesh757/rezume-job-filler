import "dotenv/config";
import Fastify from "fastify";
import cors from "@fastify/cors";
import { scoreResume } from "@rezume/analysis";
import type { AtsReport, TailoringRequest } from "@rezume/contracts";
import { atsRequestSchema, tailoringRequestSchema } from "./validation.js";
import { tailorResume } from "./tailoring/service.js";

const port = Number.parseInt(process.env.API_PORT ?? "8787", 10);
const configuredOrigin = process.env.APP_ORIGIN;
const configuredProvider = (process.env.AI_PROVIDER ?? "mock").toLowerCase();
const app = Fastify({ logger: false, bodyLimit: 750_000, disableRequestLogging: true });

await app.register(cors, {
  origin(origin, callback) {
    if (!origin) return callback(null, true);
    const isLocalDev = origin === "http://localhost:5173" || origin === "http://127.0.0.1:5173";
    callback(null, origin === configuredOrigin || isLocalDev);
  },
  methods: ["GET", "POST", "OPTIONS"],
  allowedHeaders: ["content-type"],
  maxAge: 600,
});

app.get("/api/health", async () => ({
  status: "ok",
  provider: configuredProvider,
  aiReady: configuredProvider === "mock" || (configuredProvider === "openai" && Boolean(process.env.OPENAI_API_KEY)),
}));

app.post("/api/tailor", async (request, reply) => {
  const parsed = tailoringRequestSchema.safeParse(request.body);
  if (!parsed.success) {
    return reply.code(400).send({ error: "invalid_request", message: "Check that the profile and job description match the documented request format." });
  }
  try {
    const result = await tailorResume(parsed.data as TailoringRequest);
    return reply.send(result);
  } catch (error) {
    const message = error instanceof Error && /OPENAI_API_KEY|AI_PROVIDER/.test(error.message)
      ? error.message
      : "The tailoring provider is unavailable. Check API configuration and try again.";
    return reply.code(503).send({ error: "provider_unavailable", message });
  }
});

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
  await app.listen({ host: "127.0.0.1", port: Number.isFinite(port) ? port : 8787 });
} catch {
  process.exitCode = 1;
}
