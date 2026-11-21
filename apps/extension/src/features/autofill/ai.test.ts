import { afterEach, describe, expect, it, vi } from "vitest";
import type { ResumeProfile } from "@rezume/contracts";
import profileJson from "../../../e2e/profile.json";
import { AiError, aiPost, isDraftBlocked, classifiableFields, classifyPayload, mappingsToCandidates, quotaMessage, recordUsage, relevantFacts, requestDraft, scrubFact, DRAFT_USAGE_KEY, MAX_CLASSIFY_FIELDS } from "./ai.ts";
import type { ScannedField } from "./chrome-api.ts";

const profile = profileJson as unknown as ResumeProfile;
const NO = "No confident match to a profile fact";
const f = (id: string, question: string, extra: Partial<ScannedField> = {}): ScannedField => ({ id, label: question, question, inputType: "text", kind: "text", required: false, hasValue: false, ...extra });

afterEach(() => { vi.unstubAllGlobals(); globalThis.localStorage?.removeItem(DRAFT_USAGE_KEY); });

describe("AI field matching", () => {
  it("sends only unmatched, non-sensitive, empty fields, capped at 40, question text only", () => {
    const fields = [f("a", "Alma mater"), f("b", "Social security number"), f("c", "Prefilled", { hasValue: true }), ...Array.from({ length: 50 }, (_, i) => f(`x${i}`, `Question ${i}`))];
    const chosen = classifiableFields(fields, fields.map((x) => ({ fieldId: x.id, reason: NO })));
    expect(chosen.map((x) => x.id)).not.toContain("b");
    expect(chosen.map((x) => x.id)).not.toContain("c");
    expect(chosen.length).toBe(MAX_CLASSIFY_FIELDS);
    expect(Object.keys(classifyPayload(chosen).fields[0]).sort()).toEqual(["id", "kind", "question"]);
  });

  it("AI candidates are never pre-selected; textareas only take summary/skills", () => {
    const fields = [f("a", "Alma mater"), f("t", "About you", { kind: "textarea" }), f("u", "Your stack", { kind: "textarea" })];
    const out = mappingsToCandidates([{ id: "a", key: "school", confidence: 0.99 }, { id: "t", key: "email", confidence: 0.8 }, { id: "u", key: "skills", confidence: 0.8 }], fields, new Set(), profile);
    expect(out.map((c) => c.fieldId)).toEqual(["a", "u"]);
    expect(out.every((c) => !c.selected && c.source === "ai" && c.confidence <= 0.85)).toBe(true);
  });
});

describe("draft facts", () => {
  it("never include contact details or links", () => {
    const facts = relevantFacts(profile, "Why do you want to work here? Tell us about your TypeScript experience.", "We use TypeScript and React.");
    const text = JSON.stringify(facts);
    for (const secret of [profile.contact.fullName, profile.contact.email!, profile.contact.phone!, "linkedin.com", "github.com", "example.test"]) expect(text).not.toContain(secret);
    expect(facts.length).toBeGreaterThan(0);
    expect(facts.length).toBeLessThanOrEqual(25);
    expect(text).toContain("TypeScript");
  });

  it("scrubFact removes emails, urls, phones and the user's name but keeps date ranges", () => {
    const out = scrubFact("Jordan Lee Avery (jordan.avery@example.test, +1 555 010 0142, https://x.dev) worked 2019-06 - 2022-02", profile);
    expect(out).not.toMatch(/Jordan|@|555|x\.dev/);
    expect(out).toContain("2019-06 - 2022-02");
  });
});

describe("limits mirror", () => {
  it("blocks the 4th draft in a minute and the 51st in a day", () => {
    const t = Date.UTC(2026, 10, 21, 9);
    let u = recordUsage(recordUsage(recordUsage(undefined, t), t + 1), t + 2);
    expect(quotaMessage(u, t + 3)).toMatch(/minute/);
    expect(quotaMessage(u, t + 61_000)).toBeUndefined();
    u = { day: u.day, count: 50, recent: [] };
    expect(quotaMessage(u, t + 61_000)).toMatch(/Daily AI draft limit/);
    expect(quotaMessage(u, Date.UTC(2026, 10, 22, 0, 1))).toBeUndefined();
  });
});

describe("API client", () => {
  it("times out with a friendly unavailable error", async () => {
    vi.stubGlobal("fetch", (_u: string, init: RequestInit) => new Promise((_r, reject) => init.signal?.addEventListener("abort", () => reject(new Error("aborted")))));
    await expect(aiPost("/api/autofill/classify", {}, 20)).rejects.toMatchObject({ kind: "unavailable" });
  });

  it("maps drafting_disabled and 429 to typed errors", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ error: "drafting_disabled", message: "mock mode" }), { status: 503 }));
    await expect(aiPost("/x", {}, 1000)).rejects.toMatchObject({ kind: "disabled", message: "mock mode" });
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ error: "rate_limited", message: "Daily AI draft limit reached" }), { status: 429 }));
    await expect(aiPost("/x", {}, 1000)).rejects.toBeInstanceOf(AiError);
  });

  it("requestDraft sends only question, facts and trimmed job text", async () => {
    let sent: Record<string, unknown> = {};
    vi.stubGlobal("fetch", async (_u: string, init: RequestInit) => { sent = JSON.parse(String(init.body)); return new Response(JSON.stringify({ answer: "Draft", warnings: [] }), { status: 200 }); });
    const out = await requestDraft({ question: "Why us?", profile, jobDescription: "x".repeat(9000) });
    expect(out.answer).toBe("Draft");
    expect(Object.keys(sent).sort()).toEqual(["facts", "jobDescription", "question"]);
    expect((sent.jobDescription as string).length).toBe(4000);
    expect(JSON.stringify(sent)).not.toContain(profile.contact.email!);
  });
});

describe("draft warning block", () => {
  it("blocks saving until the drafted text is edited", () => {
    const block = { text: "I grew revenue 40%.", reason: "Edit this draft before saving" };
    expect(isDraftBlocked(block, "I grew revenue 40%.")).toBe(true);
    expect(isDraftBlocked(block, "I grew revenue.")).toBe(false);
    expect(isDraftBlocked(undefined, "anything")).toBe(false);
  });
});
