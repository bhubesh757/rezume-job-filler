// Local, deterministic job-skill extraction (no network). Used as the extension's fallback, the API's mock provider,
// and to post-validate LLM output: an LLM may only return skills that are written in the job text.
import { SKILL_VOCABULARY, type SkillCategory } from "./vocabulary.js";

export const MAX_JOB_SKILLS = 40;

export interface SkillForm { text: string; caseSensitive: boolean; needsContext: boolean }
export interface SkillEntry { name: string; category: SkillCategory; forms: SkillForm[] }
/** Same shape as JobSkill in the extension's journey contract. */
export interface ExtractedSkill { name: string; required: boolean; aliases?: string[] }

const AUTO_CASE = /^[A-Z][A-Z]{1,3}$/; // 2–4 capitals: JS, RAG, SAP, REST

function parseForm(raw: string): SkillForm {
  const needsContext = raw.startsWith("~");
  const bang = raw.startsWith("!");
  const text = needsContext || bang ? raw.slice(1) : raw;
  return { text, caseSensitive: needsContext || bang || AUTO_CASE.test(text), needsContext };
}

export function parseEntry(raw: string, category: SkillCategory): SkillEntry {
  const forms = raw.split("|").map((part) => part.trim()).filter(Boolean).map(parseForm);
  return { name: forms[0].text, category, forms };
}

export const SKILL_ENTRIES: SkillEntry[] = (Object.entries(SKILL_VOCABULARY) as Array<[SkillCategory, string[]]>)
  .flatMap(([category, list]) => list.map((raw) => parseEntry(raw, category)));

const BY_FORM = new Map<string, SkillEntry>();
for (const entry of SKILL_ENTRIES) for (const form of entry.forms) {
  const key = form.text.toLowerCase();
  if (!BY_FORM.has(key)) BY_FORM.set(key, entry);
}

/** The vocabulary entry whose canonical name or alias is `nameOrAlias` (case-insensitive). */
export function findSkillEntry(nameOrAlias: string): SkillEntry | undefined {
  return BY_FORM.get((nameOrAlias ?? "").trim().toLowerCase());
}

/** Canonical display name for a skill or alias ("k8s" → "Kubernetes"); unknown names come back trimmed. */
export function canonicalSkill(nameOrAlias: string): string {
  return findSkillEntry(nameOrAlias)?.name ?? (nameOrAlias ?? "").trim();
}

// ---------- matching ----------

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function formSource(text: string, plural: boolean): string {
  let body = escape(text).replace(/-/g, "[\\s\\-]?").replace(/ +/g, "[\\s\\-]+");
  if (plural && /[A-Za-z]$/.test(text) && text.length > 1) body += "(?:e?s)?";
  return `(?<![A-Za-z0-9_@])${body}(?![A-Za-z0-9_+#]|\\.[A-Za-z0-9])`;
}

const regexCache = new Map<string, RegExp>();
function formRegex(form: SkillForm, plural = true): RegExp {
  const key = `${form.caseSensitive ? 1 : 0}${plural ? 1 : 0}${form.text}`;
  let re = regexCache.get(key);
  if (!re) {
    re = new RegExp(formSource(form.text, plural && !form.needsContext), form.caseSensitive ? "g" : "gi");
    regexCache.set(key, re);
  }
  re.lastIndex = 0;
  return re;
}

// Words that are also ordinary English ("~" forms) only count in a technical context.
const CONTEXT_BEFORE = /(?:[,/(:;|&+]\s*|\b(?:and|or|in|with|using|like|as|of|nor|e\.g\.?|i\.e\.?|including|plus|via|such as|especially|either|both|languages?|frameworks?|knowledge of|experience in|proficiency in|proficient in|expertise in|written in)\s+)$/i;
const CONTEXT_AFTER = /^(?:\s*[,/);|&]|\s+(?:and|or)\s+\S|\s*\((?:golang|lang|programming)|\s+(?:developers?|engineers?|programming|programmers?|language|languages|code|coding|codebases?|services|microservices|backend|back-end|apps?|applications?|stack|experience|skills|frameworks?|development|scripts?|scripting|lang|ecosystem|modules|libraries|SDKs?|runtime|expertise|proficiency|knowledge|based|projects?)\b|-based\b)/i;

const BLOCK_AFTER: Record<string, RegExp> = {
  Go: /^(?:\s+(?:to|ahead|beyond|above|through|live|out|back|over|on|into|for|get|far|further|wrong|right|above)\b|-(?:to|live|getter)\b)/i,
  Spring: /^\s+(?:\d{2,4}|semester|season|term|break|intern|cohort|quarter|session|graduates?|class|batch|admissions?|and\s+(?:summer|fall|autumn|winter))/i,
  R: /^(?:&|'s\b|\.\s*[A-Z][a-z])/,
  C: /^(?:&|-(?:suite|level|corp)\b|\+(?!\+)|'s\b)/i,
  Swift: /^\s+(?:action|response|delivery|decisions?|resolution|turnaround|execution)\b/i,
  Excel: /^\s+(?:at|in\s+(?:a|an|the|fast|dynamic|our|this|your)|as)\b/i,
  Unity: /^\s+(?:of|among|and\s+diversity)\b/i,
  Express: /^\s+(?:interest|consent|written|permission|delivery)\b/i,
};
const BLOCK_BEFORE: Record<string, RegExp> = {
  Spring: /\b(?:starting|start|from|until|by|this|next|last|early|late|during|the|of|summer|fall|autumn|winter)\s+(?:in\s+)?$/i,
  C: /\b(?:grade|class|section|type|level|vitamin|plan|part|schedule|appendix|category|tier|series|option)\s+$/i,
  Express: /\b(?:to|please|must|should|we|you|can|will)\s+$/i,
};
const SINGLE_LETTER_LIST_BEFORE = /(?:^|[^A-Za-z])[A-Z]\s*(?:,|and|or|&|\/)\s*$/;
const SINGLE_LETTER_LIST_AFTER = /^\s*(?:,|and|or|&)\s*[A-Z](?![A-Za-z+#])/;

function contextOk(form: SkillForm, text: string, start: number, end: number): boolean {
  if (!form.needsContext) return true;
  const before = text.slice(Math.max(0, start - 40), start);
  const after = text.slice(end, end + 40);
  if (BLOCK_AFTER[form.text]?.test(after) || BLOCK_BEFORE[form.text]?.test(before)) return false;
  if (form.text.length === 1 && (SINGLE_LETTER_LIST_BEFORE.test(before) || SINGLE_LETTER_LIST_AFTER.test(after))) return false;
  return CONTEXT_BEFORE.test(before) || CONTEXT_AFTER.test(after);
}

interface Hit { entry: SkillEntry; form: SkillForm; start: number; end: number }

/** All non-overlapping vocabulary hits in `text`, longest form first (so "React Native" wins over "React"). */
function findHits(text: string, entries: SkillEntry[] = SKILL_ENTRIES): Hit[] {
  const candidates: Hit[] = [];
  for (const entry of entries) for (const form of entry.forms) {
    const re = formRegex(form);
    for (let m = re.exec(text); m; m = re.exec(text)) {
      const start = m.index;
      const end = start + m[0].length;
      if (contextOk(form, text, start, end)) candidates.push({ entry, form, start, end });
      if (m[0].length === 0) re.lastIndex += 1;
    }
  }
  candidates.sort((a, b) => (b.end - b.start) - (a.end - a.start) || a.start - b.start);
  const taken: Hit[] = [];
  for (const hit of candidates) if (!taken.some((t) => hit.start < t.end && t.start < hit.end)) taken.push(hit);
  return taken.sort((a, b) => a.start - b.start);
}

const normalize = (text: string) => (text ?? "").normalize("NFKC").replace(/[‐-―−]/g, "-").replace(/[   ]/g, " ").replace(/[‘’]/g, "'");

/** True when `text` mentions the skill (by canonical name or any alias), with the same guards as extraction. */
export function mentionsSkill(text: string, nameOrAlias: string): boolean {
  const body = normalize(text);
  const entry = findSkillEntry(nameOrAlias);
  if (entry) return findHits(body, [entry]).length > 0;
  const name = (nameOrAlias ?? "").trim();
  if (name.length < 2) return false;
  return formRegex({ text: name, caseSensitive: false, needsContext: false }).test(body);
}

// ---------- required vs nice to have ----------

const OPTIONAL_HEADING = /\b(?:nice[\s-]to[\s-]haves?|good[\s-]to[\s-]haves?|preferred|bonus|pluses|desired|desirable|optional|extra credit|would be great|great to have|additional (?:skills|qualifications)|it'?s a plus|even better)\b/i;
const REQUIRED_HEADING = /\b(?:requirements?|required|must[\s-]haves?|qualifications?|what you(?:'ll)? (?:need|bring)|who you are|about you|minimum|basic|essential|key skills|skills|responsibilities|what you(?:'ll)? do|tech(?:nology)? stack|technologies|you have|we(?:'re| are) looking for|the role|your role)\b/i;
const INLINE_OPTIONAL = /\b(?:nice[\s-]to[\s-]have|good[\s-]to[\s-]have|(?:is|are|would be|will be|as) (?:a |an )?(?:big |huge |strong |definite |added )?(?:plus|bonus|advantage)|preferred|preferably|bonus points?|desirable|ideally|added advantage|not required|a plus|an advantage|advantageous|optional)\b/i;

const BULLET = /^\s*(?:[-*•·>–]|\d+[.)])\s+/;
const HEADING_START = /^(?:preferred|nice|good|great|bonus|requirements?|required|must|minimum|basic|qualifications?|what|who|about|key|skills|responsibilities|tech|technologies|you|we|desired|desirable|additional|extra|the role|your role|essential|optional|even better)\b/i;

/** "Preferred qualifications:" / "Nice to have" / "Requirements" as its own line (not a bullet). */
function headingOf(line: string): string | undefined {
  if (BULLET.test(line)) return undefined;
  const t = line.replace(/^[\s#*]+|[\s*]+$/g, "").trim();
  if (!t || t.length > 70 || /:\s*\S/.test(t)) return undefined;
  if (/:$/.test(t)) return t;
  return t.split(/\s+/).length <= 5 && !/[.!?,;]$/.test(t) && HEADING_START.test(t) ? t : undefined;
}

/** For each character offset, whether it sits in an optional ("nice to have") part of the text. */
function optionalAt(text: string): (index: number) => boolean {
  const ranges: Array<{ start: number; end: number; optional: boolean; line: string }> = [];
  let offset = 0;
  let sectionOptional = false;
  for (const line of text.split("\n")) {
    const start = offset;
    offset += line.length + 1;
    const heading = headingOf(line);
    if (heading) {
      // "Preferred qualifications" is optional even though it contains "qualifications".
      if (OPTIONAL_HEADING.test(heading)) sectionOptional = true;
      else if (REQUIRED_HEADING.test(heading) || /:$/.test(heading)) sectionOptional = false;
      ranges.push({ start, end: offset, optional: sectionOptional, line });
      continue;
    }
    // "Nice to have: Rust, Go" labels only its own line.
    const label = /^\s*(?:[-*•·>–]\s*)?([^:\n]{2,50}?):\s*\S/.exec(line)?.[1];
    const lineOptional = label && OPTIONAL_HEADING.test(label) ? true : label && REQUIRED_HEADING.test(label) ? false : sectionOptional;
    ranges.push({ start, end: offset, optional: lineOptional, line });
  }
  return (index: number) => {
    const range = ranges.find((r) => index >= r.start && index < r.end);
    if (!range) return false;
    if (range.optional) return true;
    // The sentence around the hit: "Kafka experience is a plus."
    const rel = index - range.start;
    const before = range.line.slice(0, rel);
    const after = range.line.slice(rel);
    const sStart = Math.max(before.lastIndexOf(". "), before.lastIndexOf("; "), before.lastIndexOf("! "), before.lastIndexOf("? ")) + 1;
    const endMatch = /[.;!?](?:\s|$)/.exec(after);
    const sentence = range.line.slice(sStart, rel + (endMatch ? endMatch.index : after.length));
    return INLINE_OPTIONAL.test(sentence);
  };
}

// ---------- extraction ----------

export interface ExtractOptions { title?: string; max?: number }

/**
 * Skills named in a job description, in order of first mention. `required` is false only when every mention sits in a
 * "nice to have / preferred / a plus" part. Aliases list the other spellings the text used ("k8s").
 */
export function extractSkills(text: string, options: ExtractOptions = {}): ExtractedSkill[] {
  const max = Math.max(0, Math.min(options.max ?? MAX_JOB_SKILLS, MAX_JOB_SKILLS));
  const body = normalize(text);
  const found = new Map<string, { name: string; required: boolean; aliases: Set<string>; first: number }>();
  const add = (hit: Hit, required: boolean, first: number) => {
    const key = hit.entry.name.toLowerCase();
    const current = found.get(key) ?? { name: hit.entry.name, required: false, aliases: new Set<string>(), first };
    current.required ||= required;
    if (hit.form.text !== hit.entry.name) current.aliases.add(hit.form.text);
    found.set(key, current);
  };
  if (options.title) for (const hit of findHits(normalize(options.title))) add(hit, true, -1);
  const optional = optionalAt(body);
  for (const hit of findHits(body)) add(hit, !optional(hit.start), hit.start);
  let list = [...found.values()].sort((a, b) => a.first - b.first);
  if (list.length > max) {
    const keep = new Set([...list.filter((s) => s.required), ...list.filter((s) => !s.required)].slice(0, max));
    list = list.filter((s) => keep.has(s));
  }
  return list.map(({ name, required, aliases }) => (aliases.size ? { name, required, aliases: [...aliases] } : { name, required }));
}

// ---------- post-validation of LLM output ----------

const initials = (name: string) => name.split(/[\s\-/]+/).filter(Boolean).map((w) => w[0]).join("").toUpperCase();
const SAFE_NAME = /^[\p{L}\p{N}][\p{L}\p{N} .+#/&()'\-]{0,79}$/u;

export interface SkillCandidate { name?: unknown; required?: unknown; aliases?: unknown }

/**
 * Keeps only candidates that are actually written in `text`: the name itself (case-insensitive, whole word) or an alias
 * that is either a known vocabulary spelling of the same skill or the acronym of its name ("NLP"). Known skills come
 * back with their canonical name; duplicates are merged; at most `max` (40) are returned.
 */
export function validateSkills(text: string, candidates: unknown, max = MAX_JOB_SKILLS): ExtractedSkill[] {
  if (!Array.isArray(candidates)) return [];
  const body = normalize(text);
  const out = new Map<string, ExtractedSkill>();
  for (const raw of candidates.slice(0, 200) as SkillCandidate[]) {
    if (out.size >= max) break;
    const name = typeof raw?.name === "string" ? raw.name.replace(/\s+/g, " ").trim() : "";
    if (!name || !SAFE_NAME.test(name)) continue;
    const llmAliases = Array.isArray(raw.aliases) ? raw.aliases.filter((a): a is string => typeof a === "string").map((a) => a.trim()).filter((a) => a && a.length <= 60).slice(0, 10) : [];
    const entry = findSkillEntry(name) ?? llmAliases.map(findSkillEntry).find(Boolean);
    const canonical = entry?.name ?? name;
    const plain = (form: string) => formRegex({ text: form, caseSensitive: false, needsContext: false }).test(body);
    const seen: string[] = [];
    if (entry) {
      for (const form of entry.forms) if (findHits(body, [{ ...entry, forms: [form] }]).length || (!form.needsContext && !form.caseSensitive && plain(form.text))) seen.push(form.text);
    } else if (plain(name)) seen.push(name);
    for (const alias of llmAliases) {
      if (seen.some((s) => s.toLowerCase() === alias.toLowerCase())) continue;
      const known = entry?.forms.some((f) => f.text.toLowerCase() === alias.toLowerCase());
      const acronym = /^[A-Z0-9]{2,6}$/.test(alias) && alias === initials(canonical);
      if ((known || acronym) && formRegex({ text: alias, caseSensitive: true, needsContext: false }).test(body)) seen.push(alias);
    }
    if (!seen.length) continue;
    const key = canonical.toLowerCase();
    const aliases = [...new Set(seen.filter((s) => s.toLowerCase() !== key))];
    const required = raw.required !== false;
    const existing = out.get(key);
    if (existing) { existing.required ||= required; continue; }
    out.set(key, aliases.length ? { name: canonical, required, aliases } : { name: canonical, required });
  }
  return [...out.values()];
}
