// GET /api/rules (#17): the versioned rules DATA bundle (ATS fingerprints, portal selectors, question synonyms)
// the extension overlays on its bundled copy. Never code. Read from a JSON file (RULES_PATH, else the extension's
// bundled default-rules.json), validated at startup with the same validator the extension uses, and served with a
// strong ETag so clients revalidate cheaply (If-None-Match → 304). Public data: no access token needed.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import type { FastifyInstance } from "fastify";
import { RULES_LIMITS, validateRules, type RulesData } from "../../../extension/src/engine/rules/validate.js";

export interface LoadedRules { bundle: RulesData; body: string; etag: string; path: string }
export type RulesLoad = { ok: true; rules: LoadedRules } | { ok: false; problem: string };

/** Reads and validates a rules file. Problems never include file contents. */
export function loadRules(path: string): RulesLoad {
  let text: string;
  try {
    if (statSync(path).size > RULES_LIMITS.maxBytes) return { ok: false, problem: `rules file ${path} is larger than ${RULES_LIMITS.maxBytes} bytes` };
    text = readFileSync(path, "utf8");
  } catch {
    return { ok: false, problem: `rules file ${path} could not be read` };
  }
  const checked = validateRules(text);
  if (!checked.ok || !checked.bundle) return { ok: false, problem: `rules file ${path} is invalid: ${checked.errors.slice(0, 5).join("; ")}` };
  const body = JSON.stringify(checked.bundle);
  const etag = `"${createHash("sha256").update(body).digest("hex").slice(0, 32)}"`;
  return { ok: true, rules: { bundle: checked.bundle, body, etag, path } };
}

/**
 * RULES_PATH when set (must be valid, or the server refuses to start); otherwise the first default location that
 * exists (also validated). `rules` is undefined when no file is found: the route then answers 404.
 */
export function rulesFromEnv(env: Record<string, string | undefined>, defaults: string[]): { rules?: LoadedRules; problem?: string } {
  const configured = env.RULES_PATH?.trim();
  if (configured) {
    const loaded = loadRules(configured);
    return loaded.ok ? { rules: loaded.rules } : { problem: loaded.problem };
  }
  const found = defaults.find((p) => p && existsSync(p));
  if (!found) return {};
  const loaded = loadRules(found);
  return loaded.ok ? { rules: loaded.rules } : { problem: loaded.problem };
}

/** If-None-Match handling: "*", comma-separated lists and weak validators (W/"…") all match by opaque tag. */
export function etagMatches(header: string | string[] | undefined, etag: string): boolean {
  if (!header) return false;
  const value = Array.isArray(header) ? header.join(",") : header;
  if (value.trim() === "*") return true;
  const strip = (t: string) => t.trim().replace(/^W\//, "");
  return value.split(",").some((t) => strip(t) === strip(etag));
}

export function registerRules(app: FastifyInstance, rules: LoadedRules | undefined) {
  app.get("/api/rules", async (request, reply) => {
    if (!rules) return reply.code(404).send({ error: "rules_unavailable", message: "This server has no rules bundle; the extension keeps its bundled rules." });
    reply.header("etag", rules.etag).header("cache-control", "public, max-age=300, must-revalidate").header("x-rules-version", rules.bundle.version);
    if (etagMatches(request.headers["if-none-match"], rules.etag)) return reply.code(304).send();
    return reply.type("application/json; charset=utf-8").send(rules.body);
  });
}
