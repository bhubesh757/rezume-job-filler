import assert from "node:assert/strict";
import test from "node:test";
import { createSampleProfile } from "../../extension/src/features/resume/storage.ts";
import { tailorResume } from "../src/tailoring/service.ts";

type Captured = { url: string; init: RequestInit };

// Stubs the Gemini endpoint; no network access and no real key are used.
async function runGemini(suggestions: unknown[], jobDescription?: string, status = 200) {
  const profile = createSampleProfile();
  const bullet = profile.experience[0].bullets[0];
  const captured: Captured[] = [];
  const realFetch = globalThis.fetch;
  const prev = { provider: process.env.AI_PROVIDER, key: process.env.GEMINI_API_KEY, model: process.env.AI_MODEL };
  process.env.AI_PROVIDER = "gemini";
  process.env.GEMINI_API_KEY = "test-placeholder";
  delete process.env.AI_MODEL;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    captured.push({ url, init });
    const body = { candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify({ suggestions }) }] } }] };
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
  try {
    const result = await tailorResume({ profile, jobDescription: jobDescription ?? `We need someone who built reusable interface components. Kubernetes and GraphQL preferred.` });
    return { result, captured, profile, bullet };
  } finally {
    globalThis.fetch = realFetch;
    for (const [envKey, value] of [["AI_PROVIDER", prev.provider], ["GEMINI_API_KEY", prev.key], ["AI_MODEL", prev.model]] as const) {
      if (value === undefined) delete process.env[envKey]; else process.env[envKey] = value;
    }
  }
}

test("gemini request: key in header, default model, no contact data sent", async () => {
  const { captured, profile } = await runGemini([]);
  assert.equal(captured.length, 1);
  const { url, init } = captured[0];
  assert.match(url, /\/models\/gemini-flash-lite-latest:generateContent$/);
  assert.ok(!url.includes("test-placeholder"), "API key must not be in the URL");
  assert.equal((init.headers as Record<string, string>)["x-goog-api-key"], "test-placeholder");
  const body = String(init.body);
  assert.ok(!body.includes(profile.contact.email!), "email must not be sent");
  assert.ok(!body.includes(profile.contact.phone!), "phone must not be sent");
  assert.ok(!body.includes(profile.contact.fullName), "name must not be sent");
  assert.match(body, /responseMimeType/);
});

test("fabricated claims are blocked; a faithful rewrite stays reviewable", async () => {
  const cases = [
    "Built reusable interface components and holds a doctorate in computer science.",
    "Built reusable interface components and managed a team of engineers.",
    "Built reusable interface components with Kubernetes and GraphQL.",
    "Certified engineer who built reusable interface components.",
    "Built reusable interface components, bringing 8 years of experience.",
  ];
  for (const proposedText of cases) {
    const { result } = await runGeminiAgainstOwnProfile(proposedText);
    assert.equal(result.suggestions[0].status, "blocked", proposedText);
  }
  const ok = await runGeminiAgainstOwnProfile("Built reusable interface components for an internal planning tool, with a focus on consistency.");
  assert.equal(ok.result.suggestions[0].status, "needs_review", ok.result.suggestions[0].validationIssues.join(" | "));
});

test("gemini HTTP errors surface a safe, actionable message", async () => {
  await assert.rejects(() => runGemini([], undefined, 403), /Gemini request failed with status 403\. Check GEMINI_API_KEY/);
});

// Helper that cites the bullet of the same profile instance the service validates against.
async function runGeminiAgainstOwnProfile(proposedText: string) {
  const profile = createSampleProfile();
  const bullet = profile.experience[0].bullets[0];
  const realFetch = globalThis.fetch;
  const prev = { provider: process.env.AI_PROVIDER, key: process.env.GEMINI_API_KEY };
  process.env.AI_PROVIDER = "gemini";
  process.env.GEMINI_API_KEY = "test-placeholder";
  const suggestion = { section: "experience", targetId: bullet.id, originalText: bullet.text, proposedText, sourceFactIds: [bullet.id], matchedRequirements: ["reusable interface components"], rationale: "r", confidence: "high" };
  globalThis.fetch = (async () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ suggestions: [suggestion] }) }] } }] }), { status: 200 })) as typeof fetch;
  try {
    const result = await tailorResume({ profile, jobDescription: "We need someone who built reusable interface components. Kubernetes and GraphQL preferred. PhD a plus. Must have led a team of engineers." });
    return { result };
  } finally {
    globalThis.fetch = realFetch;
    if (prev.provider === undefined) delete process.env.AI_PROVIDER; else process.env.AI_PROVIDER = prev.provider;
    if (prev.key === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = prev.key;
  }
}
