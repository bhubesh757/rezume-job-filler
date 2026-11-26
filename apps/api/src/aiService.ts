// Optional forwarding of the AI routes to the Python AI service (apps/ai).
// When AI_SERVICE_URL is set, /api/autofill/classify, /api/autofill/draft, /api/tailor (and the AI health/check) are
// answered by the Python service; the Node access-token gate, request validation and rate limits stay in front, and
// Node re-applies its own output checks (classify sanitising, contact scrubbing, tailoring provenance rules) to what
// comes back. When AI_SERVICE_URL is unset, nothing here runs and the TypeScript path is unchanged.
// Nothing here logs request or response bodies.
import type { TailoringRequest, TailoringResponse, TailoringSuggestion } from "@rezume/contracts";
import { sanitizeMappings, type ClassifyRequest } from "./autofill/classify.js";
import { scrubContact, type DraftRequest } from "./autofill/draft.js";
import { revalidateSuggestions } from "./tailoring/service.js";
import { validateSkills } from "@rezume/analysis/skills";

export const AI_SERVICE_HEADER = "x-ai-service-token";
export const AI_SERVICE_TIMEOUTS = { classify: 15_000, draft: 30_000, tailor: 50_000, health: 3_000, check: 20_000, skills: 25_000 } as const;

export interface AiServiceConfig { url: string; token: string }
export interface Forwarded { status: number; body: Record<string, unknown> }

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

/** Reads AI_SERVICE_URL / AI_SERVICE_TOKEN. Returns a problem string instead when the configuration is unsafe. */
export function aiServiceConfigFromEnv(env: NodeJS.ProcessEnv = process.env): AiServiceConfig | { problem: string } | undefined {
  const raw = env.AI_SERVICE_URL?.trim();
  if (!raw) return undefined;
  let url: URL;
  // A bare "host:port" (Render's fromService hostport on a private network) means plain http inside that network.
  try { url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`); } catch { return { problem: "AI_SERVICE_URL is not a valid URL." }; }
  if (url.protocol !== "http:" && url.protocol !== "https:") return { problem: "AI_SERVICE_URL must start with http:// or https://." };
  const token = env.AI_SERVICE_TOKEN?.trim() ?? "";
  // Fail closed: never send profile facts to a non-local AI service without the shared secret.
  if (!token && !LOOPBACK_HOSTS.has(url.hostname)) return { problem: "AI_SERVICE_TOKEN must be set when AI_SERVICE_URL is not a loopback address." };
  return { url: url.toString().replace(/\/+$/, ""), token };
}

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);

async function call(config: AiServiceConfig, method: "GET" | "POST", path: string, body: unknown, timeoutMs: number): Promise<{ status: number; json: unknown } | undefined> {
  try {
    const response = await fetch(`${config.url}${path}`, {
      method,
      headers: { ...(config.token ? { [AI_SERVICE_HEADER]: config.token } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "error",
    });
    const json = await response.json().catch(() => undefined);
    return { status: response.status, json };
  } catch {
    return undefined; // network error, timeout or redirect: reported as unavailable, never with details
  }
}

/** Maps a non-2xx (or missing) AI-service answer to today's {error, message} responses. */
function mapError(result: { status: number; json: unknown } | undefined, unavailable: string): Forwarded {
  if (!result) return { status: 503, body: { error: "provider_unavailable", message: unavailable } };
  if (result.status === 401 || result.status === 403) {
    return { status: 503, body: { error: "provider_unavailable", message: "The AI service rejected the API's credentials. Check AI_SERVICE_TOKEN on both services." } };
  }
  const json = isRecord(result.json) ? result.json : {};
  const error = typeof json.error === "string" && /^[a-z_]{1,40}$/.test(json.error) ? json.error : undefined;
  const message = typeof json.message === "string" && json.message.length <= 300 ? json.message : undefined;
  if (error && message && [400, 413, 429, 503].includes(result.status)) return { status: result.status, body: { error, message } };
  return { status: 503, body: { error: "provider_unavailable", message: unavailable } };
}

export async function forwardClassify(config: AiServiceConfig, request: ClassifyRequest): Promise<Forwarded> {
  const unavailable = "Field suggestions are unavailable right now.";
  const result = await call(config, "POST", "/classify", request, AI_SERVICE_TIMEOUTS.classify);
  if (!result || result.status !== 200 || !isRecord(result.json)) return mapError(result, unavailable);
  const provider = typeof result.json.provider === "string" ? result.json.provider.slice(0, 40) : "ai-service";
  // Same sanitising as the Gemini path: known ids and keys only, textarea rule, confidence capped at 0.85.
  return { status: 200, body: { provider, mappings: sanitizeMappings(result.json, request) } };
}

export async function forwardDraft(config: AiServiceConfig, request: DraftRequest): Promise<Forwarded> {
  const unavailable = "AI drafting is unavailable right now.";
  const result = await call(config, "POST", "/draft", request, AI_SERVICE_TIMEOUTS.draft);
  if (!result || result.status !== 200 || !isRecord(result.json)) return mapError(result, unavailable);
  const data = result.json;
  const ids = new Set(request.facts.map((f) => f.id));
  const answer = typeof data.answer === "string" ? scrubContact(data.answer).trim().slice(0, request.maxLength ?? 10_000) : "";
  return {
    status: 200,
    body: {
      provider: typeof data.provider === "string" ? data.provider.slice(0, 40) : "ai-service",
      answer,
      usedFactIds: answer && Array.isArray(data.usedFactIds) ? [...new Set(data.usedFactIds.map(String).filter((id) => ids.has(id)))] : [],
      warnings: Array.isArray(data.warnings) ? data.warnings.filter((w): w is string => typeof w === "string").map((w) => w.slice(0, 300)).slice(0, 8) : [],
    },
  };
}

export async function forwardTailor(config: AiServiceConfig, request: TailoringRequest): Promise<Forwarded> {
  const unavailable = "The tailoring provider is unavailable. Check API configuration and try again.";
  const result = await call(config, "POST", "/tailor", request, AI_SERVICE_TIMEOUTS.tailor);
  if (!result || result.status !== 200 || !isRecord(result.json)) return mapError(result, unavailable);
  const data = result.json as Partial<TailoringResponse>;
  if (!Array.isArray(data.suggestions) || !Array.isArray(data.limitations)) return mapError(undefined, unavailable);
  // Defence in depth: Node's own provenance rules run again, so a suggestion can only get stricter on the way back.
  const suggestions = revalidateSuggestions(request, data.suggestions.slice(0, 30) as TailoringSuggestion[]);
  const limitations = data.limitations.filter((l): l is string => typeof l === "string").slice(0, 10);
  if (suggestions.some((s) => s.status === "blocked") && !limitations.some((l) => /failed provenance checks/.test(l))) {
    limitations.push("One or more suggestions failed provenance checks and must not be accepted as-is.");
  }
  return { status: 200, body: { requestId: typeof data.requestId === "string" ? data.requestId : crypto.randomUUID(), suggestions, limitations } };
}

/** /api/jobs/skills → POST /skills. The answer is validated again here: only skills written in the job text survive. */
export async function forwardJobSkills(config: AiServiceConfig, request: { text: string; title?: string }): Promise<Forwarded> {
  const unavailable = "Skill extraction by AI is unavailable right now. The extension falls back to its local list.";
  const result = await call(config, "POST", "/skills", request, AI_SERVICE_TIMEOUTS.skills);
  if (!result || result.status !== 200 || !isRecord(result.json)) return mapError(result, unavailable);
  const data = result.json;
  if (!Array.isArray(data.skills)) return mapError(undefined, unavailable);
  return {
    status: 200,
    body: {
      skills: validateSkills(`${request.title ?? ""}\n${request.text}`, data.skills),
      source: data.source === "llm" ? "llm" : "local",
      cachedAt: new Date().toISOString(),
    },
  };
}

/** Provider fields for /api/health, read from the AI service's /health (no auth needed there). */
export async function aiServiceHealth(config: AiServiceConfig): Promise<{ provider: string; aiReady: boolean; model: string } | undefined> {
  const result = await call(config, "GET", "/health", undefined, AI_SERVICE_TIMEOUTS.health);
  if (!result || result.status !== 200 || !isRecord(result.json)) return undefined;
  const { provider, aiReady, model } = result.json;
  return { provider: typeof provider === "string" ? provider : "unknown", aiReady: aiReady === true, model: typeof model === "string" ? model : "unknown" };
}

/** /api/ai/check through the AI service: one tiny synthetic provider call there (no user data). */
export async function aiServiceCheck(config: AiServiceConfig): Promise<{ provider: string; model: string; ok: boolean; latencyMs: number; message: string }> {
  const started = Date.now();
  const result = await call(config, "GET", "/check", undefined, AI_SERVICE_TIMEOUTS.check);
  const json = result && result.status === 200 && isRecord(result.json) ? result.json : undefined;
  if (!json) {
    const message = result && (result.status === 401 || result.status === 403) ? "The AI service rejected the API's credentials. Check AI_SERVICE_TOKEN on both services." : "The AI service could not be reached.";
    return { provider: "ai-service", model: "unknown", ok: false, latencyMs: Date.now() - started, message };
  }
  return {
    provider: typeof json.provider === "string" ? json.provider : "ai-service",
    model: typeof json.model === "string" ? json.model : "unknown",
    ok: json.ok === true,
    latencyMs: typeof json.latencyMs === "number" ? json.latencyMs : Date.now() - started,
    message: typeof json.message === "string" ? json.message.slice(0, 300) : "",
  };
}
