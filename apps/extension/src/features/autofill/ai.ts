// Extension-side AI client for autofill: field matching (question text only) and per-question answer drafts.
// Drafts send only profile facts relevant to the question — never name, email, phone, address or links.
// Nothing here is auto-selected or auto-saved; the user reviews every AI result.
import type { ResumeProfile } from "@rezume/contracts";
import { ACCESS_HEADER, loadConnection } from "../connection/apiConfig";
import { fieldLabel, flattenProfile, isSensitiveField, matchOption, PROFILE_FACT_LABELS, type AutofillCandidate, type ScannedField } from "./chrome-api";

export const CLASSIFY_TIMEOUT_MS = 15_000;
export const DRAFT_TIMEOUT_MS = 25_000;
export const MAX_CLASSIFY_FIELDS = 40;
export const MAX_DRAFT_FACTS = 25;
export const MAX_JOB_CHARS = 4_000;
export const DRAFTS_PER_MINUTE = 3;
export const DRAFTS_PER_DAY = 50;
export const DRAFT_USAGE_KEY = "rezume.ai.drafts.v1";
const NO_MATCH = "No confident match to a profile fact";
const TEXTAREA_KEYS = new Set(["summary", "skills"]);

export type AiErrorKind = "unavailable" | "disabled" | "limit" | "invalid";
export class AiError extends Error {
  constructor(message: string, readonly kind: AiErrorKind) { super(message); }
}

/** POST to the configured API with its own timeout, so a sleeping API never leaves the panel waiting. */
export async function aiPost<T>(path: string, body: unknown, timeoutMs: number): Promise<T> {
  const { baseUrl, accessToken } = await loadConnection();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response: Response;
  try {
    response = await fetch(`${baseUrl}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(accessToken ? { [ACCESS_HEADER]: accessToken } : {}) },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch {
    throw new AiError(controller.signal.aborted
      ? `The API did not answer within ${Math.round(timeoutMs / 1000)} seconds. A free hosted API may be waking up; try again in a minute.`
      : "Could not reach the API. Check the connection settings.", "unavailable");
  } finally { clearTimeout(timer); }
  if (!response.ok) {
    const data = await response.json().catch(() => ({})) as { error?: unknown; message?: unknown };
    const message = typeof data.message === "string" ? data.message : `API returned ${response.status}`;
    throw new AiError(message, data.error === "drafting_disabled" ? "disabled" : response.status === 429 ? "limit" : response.status === 400 ? "invalid" : "unavailable");
  }
  return response.json() as Promise<T>;
}

// ---------- field matching ----------

/** Fields the rules could not place that may be sent to AI (question text and choice labels only). */
export function classifiableFields(scanned: ScannedField[], left: Array<{ fieldId: string; reason: string }>): ScannedField[] {
  const ids = new Set(left.filter((s) => s.reason === NO_MATCH).map((s) => s.fieldId));
  return scanned.filter((f) => ids.has(f.id) && !isSensitiveField(f) && !f.hasValue && f.kind !== "checkbox").slice(0, MAX_CLASSIFY_FIELDS);
}

export function classifyPayload(fields: ScannedField[]) {
  return { fields: fields.map((f) => ({ id: f.id, question: fieldLabel(f).slice(0, 300), kind: f.kind ?? "text", ...(f.options?.length ? { options: f.options.slice(0, 60).map((o) => o.slice(0, 120)) } : {}) })) };
}

/** Turns AI key mappings into reviewable candidates. Values come from the local profile; never pre-selected. */
export function mappingsToCandidates(mappings: Array<{ id: string; key: string; confidence: number }>, fields: ScannedField[], taken: Set<string>, profile: ResumeProfile): AutofillCandidate[] {
  const values = flattenProfile(profile);
  return mappings.flatMap((m) => {
    const field = fields.find((f) => f.id === m.id);
    let value = values[m.key] ?? "";
    if (!field || taken.has(field.id) || !value) return [];
    if (field.kind === "textarea" && !TEXTAREA_KEYS.has(m.key)) return [];
    if (["select", "radio", "combobox"].includes(field.kind ?? "") && field.options?.length) {
      const option = matchOption(field.options, value, m.key);
      if (!option) return [];
      value = option;
    }
    return [{ fieldId: field.id, label: fieldLabel(field), inputType: field.inputType, required: field.required, value, selected: false, confidence: Math.min(0.85, m.confidence), source: "ai" as const, factKey: m.key, reason: `AI suggestion: looks like your ${PROFILE_FACT_LABELS[m.key] ?? m.key}. Check before filling.` }];
  });
}

export async function classifyUnknownFields(fields: ScannedField[]) {
  if (!fields.length) return [];
  const result = await aiPost<{ mappings?: Array<{ id: string; key: string; confidence: number }> }>("/api/autofill/classify", classifyPayload(fields), CLASSIFY_TIMEOUT_MS);
  return result.mappings ?? [];
}

// ---------- drafting ----------

const EMAIL = /[\w.+-]+@[\w-]+(\.[\w-]+)+/g;
const URL_RE = /\b(?:https?:\/\/|www\.)\S+/gi;
const PHONE = /\+?\d[\d\s().-]{7,}\d/g;
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Removes contact details (and the user's own name) from a fact before it can leave the browser. */
export function scrubFact(text: string, profile: ResumeProfile): string {
  let out = text.replace(EMAIL, "").replace(URL_RE, "").replace(PHONE, (m) => ((m.match(/\d/g) ?? []).length >= 10 && !/^\d{4}-\d{2}\b/.test(m) ? "" : m));
  const c = profile.contact;
  for (const value of [c.fullName, c.email, c.phone, c.location, c.website, ...c.links.map((l) => l.url)]) {
    if (value && value.trim().length > 2) out = out.replace(new RegExp(escape(value.trim()), "gi"), "");
  }
  return out.replace(/\s{2,}/g, " ").replace(/\s+([,.;])/g, "$1").trim();
}

const STOP = new Set(["the", "and", "for", "with", "you", "your", "our", "are", "will", "can", "who", "what", "why", "how", "from", "this", "that", "have", "has", "into", "about", "their", "work", "want", "would", "tell", "describe", "please", "here", "role", "position", "company", "team"]);
const terms = (text: string) => new Set((text.toLowerCase().match(/[\p{L}\p{N}+#.]{3,}/gu) ?? []).filter((t) => !STOP.has(t)).map((t) => t.replace(/(ing|ed|s)$/, "")));

/** Profile facts relevant to the question (and job), contact details excluded, at most MAX_DRAFT_FACTS. */
export function relevantFacts(profile: ResumeProfile, question: string, jobDescription = ""): Array<{ id: string; text: string }> {
  const all: Array<{ id: string; text: string; base: number }> = [];
  if (profile.headline) all.push({ id: "headline", text: `Headline: ${profile.headline}`, base: 1 });
  if (profile.summary?.text) all.push({ id: profile.summary.id, text: `Summary: ${profile.summary.text}`, base: 2 });
  profile.experience.forEach((role, i) => {
    const dates = [role.startDate, role.current ? "present" : role.endDate].filter(Boolean).join(" to ");
    all.push({ id: role.id, text: `Role: ${role.title} at ${role.employer}${dates ? `, ${dates}` : ""}`, base: i === 0 ? 2 : 1 });
    for (const bullet of role.bullets) all.push({ id: bullet.id, text: `At ${role.employer}: ${bullet.text}`, base: 0 });
  });
  profile.skills.forEach((skill, i) => all.push({ id: skill.id, text: `Skill: ${skill.name}`, base: i < 8 ? 0.5 : 0 }));
  for (const e of profile.education) all.push({ id: e.id, text: `Education: ${[e.degree, e.field, e.institution, e.details].filter(Boolean).join(", ")}`, base: 0.5 });
  for (const c of profile.certifications) all.push({ id: c.id, text: `Certification: ${[c.name, c.issuer, c.date].filter(Boolean).join(", ")}`, base: 0 });
  for (const p of profile.projects) all.push({ id: p.id, text: `Project: ${[p.name, p.details].filter(Boolean).join(" - ")}`, base: 0 }); // url never included

  const q = terms(question);
  const job = terms(jobDescription);
  const scored = all.map((fact, index) => {
    const t = terms(fact.text);
    let score = fact.base;
    for (const w of t) { if (q.has(w)) score += 3; if (job.has(w)) score += 1; }
    return { ...fact, index, score };
  });
  return scored.filter((f) => f.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, MAX_DRAFT_FACTS)
    .sort((a, b) => a.index - b.index)
    .map((f) => ({ id: f.id.slice(0, 80), text: scrubFact(f.text, profile).slice(0, 600) }))
    .filter((f) => f.text.length > 0);
}

// Client-side mirror of the server's draft limits (the server enforces them too).
type Usage = { day: string; count: number; recent: number[] };
type Area = { get(key: string): Promise<Record<string, unknown>>; set(items: Record<string, unknown>): Promise<void> };
const area = () => (globalThis as typeof globalThis & { chrome?: { storage?: { local?: Area } } }).chrome?.storage?.local;
async function readUsage(): Promise<Usage | undefined> {
  try {
    const local = area();
    if (local) return (await local.get(DRAFT_USAGE_KEY))[DRAFT_USAGE_KEY] as Usage | undefined;
    const raw = globalThis.localStorage?.getItem(DRAFT_USAGE_KEY);
    return raw ? JSON.parse(raw) as Usage : undefined;
  } catch { return undefined; }
}
async function writeUsage(usage: Usage) {
  try {
    const local = area();
    if (local) await local.set({ [DRAFT_USAGE_KEY]: usage });
    else globalThis.localStorage?.setItem(DRAFT_USAGE_KEY, JSON.stringify(usage));
  } catch { /* the server still enforces limits */ }
}

/** Returns a message when a draft would exceed the limits; otherwise undefined. Pure, for testing. */
export function quotaMessage(usage: Usage | undefined, now = Date.now()): string | undefined {
  const day = new Date(now).toISOString().slice(0, 10);
  if (!usage || usage.day !== day) return undefined;
  if (usage.count >= DRAFTS_PER_DAY) return `Daily AI draft limit reached (${DRAFTS_PER_DAY} per day). It resets at midnight UTC; you can still answer questions yourself.`;
  if (usage.recent.filter((t) => now - t < 60_000).length >= DRAFTS_PER_MINUTE) return `Too many drafts in a minute (limit ${DRAFTS_PER_MINUTE}). Wait a moment and try again.`;
  return undefined;
}
export function recordUsage(usage: Usage | undefined, now = Date.now()): Usage {
  const day = new Date(now).toISOString().slice(0, 10);
  const base = usage && usage.day === day ? usage : { day, count: 0, recent: [] };
  return { day, count: base.count + 1, recent: [...base.recent.filter((t) => now - t < 60_000), now] };
}

export interface DraftOutcome { answer: string; warnings: string[] }

/** A draft with warnings stays blocked from saving until its text differs from what the AI produced. */
export interface DraftBlock { text: string; reason: string }
export const isDraftBlocked = (block: DraftBlock | undefined, value: string) => Boolean(block && block.text === value);

/** Drafts one answer. Throws AiError with a user-facing message when it cannot. */
export async function requestDraft(input: { question: string; profile: ResumeProfile; jobDescription?: string; maxLength?: number }): Promise<DraftOutcome> {
  const blocked = quotaMessage(await readUsage());
  if (blocked) throw new AiError(blocked, "limit");
  const facts = relevantFacts(input.profile, input.question, input.jobDescription);
  if (!facts.length) throw new AiError("Your profile has no details that relate to this question yet. Add them in the Resume tab or answer it yourself.", "invalid");
  const job = input.jobDescription?.trim().slice(0, MAX_JOB_CHARS);
  const body = {
    question: input.question.slice(0, 300),
    facts,
    ...(job ? { jobDescription: job } : {}),
    ...(input.maxLength && input.maxLength >= 20 ? { maxLength: Math.min(10_000, Math.floor(input.maxLength)) } : {}),
  };
  const result = await aiPost<{ answer?: string; warnings?: string[] }>("/api/autofill/draft", body, DRAFT_TIMEOUT_MS);
  await writeUsage(recordUsage(await readUsage()));
  return { answer: typeof result.answer === "string" ? result.answer : "", warnings: Array.isArray(result.warnings) ? result.warnings.map(String) : [] };
}
