// Remote rules (#17): strict validation and merging of the versioned rules DATA (never code; MV3 forbids remote code).
// Pure and import-free on purpose: the API (apps/api/src/rules) imports this file directly to validate the bundle
// it serves, and inside the extension only the page engine (content.js) may import it — content.js must not share a
// module with the background or the panel (see vite.config.ts), so the background does not import this file.
//
// The shape mirrors RulesBundle in src/features/journey/contracts.ts (a type test keeps the two in step).

export interface RulesPortal {
  portal: string;
  hostPattern: string;
  pathPattern?: string;
  title?: string;
  company?: string;
  location?: string;
  salary?: string;
  description?: string;
}

export interface RulesData {
  schema: 1;
  version: string;
  issuedAt: string;
  atsHosts: Array<{ system: string; pattern: string }>;
  atsMarkers: Array<{ system: string; selector: string }>;
  portals: RulesPortal[];
  questionSynonyms: Record<string, string[]>;
  sensitiveQuestions?: string[];
}

export interface RulesValidation { ok: boolean; bundle?: RulesData; errors: string[] }

export const RULES_LIMITS = {
  maxBytes: 256 * 1024,
  maxAtsHosts: 120,
  maxAtsMarkers: 120,
  maxPortals: 50,
  maxSynonymKeys: 200,
  maxPhrasesPerKey: 60,
  maxPhraseLength: 120,
  maxSensitive: 300,
  maxPatternLength: 200,
  maxUnboundedQuantifiers: 6,
  maxGroupDepth: 8,
  maxSelectorLength: 1000,
  maxSelectorParts: 24,
} as const;

const TOP_KEYS = new Set(["schema", "version", "issuedAt", "atsHosts", "atsMarkers", "portals", "questionSynonyms", "sensitiveQuestions"]);
const PORTAL_KEYS = new Set(["portal", "hostPattern", "pathPattern", "title", "company", "location", "salary", "description"]);
const PORTAL_SELECTORS = ["title", "company", "location", "salary", "description"] as const;
const NAME = /^[a-z][a-z0-9_]{1,31}$/;
const SYNONYM_KEY = /^[a-z][a-z0-9_]{0,47}$/;
const VERSION = /^(\d{4})\.(\d{1,2})\.(\d{1,2})-(\d{1,4})$/;
const ISO = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2}))?$/;
/** A normalised phrase: lowercase words of letters/digits separated by single spaces. */
const PHRASE = /^[a-z0-9]+( [a-z0-9]+)*$/;

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);

// ---------- regular expressions (RegExp source strings) ----------

/**
 * Problems with a RegExp source, or [] when it is acceptable. `anchor` demands "$" at the end (host patterns, so
 * "greenhouse.io.evil.test" cannot match) or "^" at the start (path patterns). Rejects back-references and the
 * usual catastrophic-backtracking shapes: a quantified group that itself contains an unbounded quantifier
 * ("(a+)+", "(\w*)*", "(x+){2,}"), a quantified group with an empty or duplicated alternative ("(a|a)*", "(|a)+"),
 * and too many unbounded quantifiers or too deep nesting.
 */
export function regexProblems(source: unknown, anchor?: "end" | "start"): string[] {
  if (typeof source !== "string") return ["must be a string"];
  if (!source.length) return ["must not be empty"];
  if (source.length > RULES_LIMITS.maxPatternLength) return [`longer than ${RULES_LIMITS.maxPatternLength} characters`];
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(source)) return ["contains control characters"];
  try { new RegExp(source); } catch { return ["does not compile"]; }
  const problems: string[] = [];
  if (anchor === "end" && !/(^|[^\\])\$$/.test(source)) problems.push("must end with $");
  if (anchor === "start" && !source.startsWith("^")) problems.push("must start with ^");
  if (/\\[1-9]|\\k</.test(source)) problems.push("back-references are not allowed");
  problems.push(...backtrackingProblems(source));
  return problems;
}

interface Frame { quantified: boolean; alternatives: string[] }

function backtrackingProblems(src: string): string[] {
  const stack: Frame[] = [{ quantified: false, alternatives: [] }];
  let unbounded = 0;
  let maxDepth = 0;
  const altStarts: number[] = [0];
  // Reads a quantifier at i: returns [length, unbounded] or undefined.
  const quantifierAt = (i: number): [number, boolean] | undefined => {
    const c = src[i];
    if (c === "*" || c === "+") return [src[i + 1] === "?" ? 2 : 1, true];
    if (c === "?") return [src[i + 1] === "?" ? 2 : 1, false];
    if (c === "{") {
      const m = /^\{(\d+)(,(\d*))?\}\??/.exec(src.slice(i));
      if (!m) return undefined;
      // {n,} and large repeat counts ({12}, {2,50}) count as unbounded.
      const big = m[2] === undefined ? Number(m[1]) >= 10 : m[3] === "" || Number(m[3]) >= 10;
      return [m[0].length, big];
    }
    return undefined;
  };
  for (let i = 0; i < src.length; i += 1) {
    const c = src[i];
    if (c === "\\") { i += 1; continue; }
    if (c === "[") {
      // Character class: skip to the closing bracket (escapes honoured).
      let j = i + 1;
      if (src[j] === "^") j += 1;
      if (src[j] === "]") j += 1;
      while (j < src.length && src[j] !== "]") j += src[j] === "\\" ? 2 : 1;
      i = j;
      continue;
    }
    if (c === "(") {
      let j = i;
      if (src[i + 1] === "?") {
        j = i + 2;
        if (src[j] === "<" && src[j + 1] !== "=" && src[j + 1] !== "!") { while (j < src.length && src[j] !== ">") j += 1; }
        else if (src[j] === "<") j += 1;
      }
      stack.push({ quantified: false, alternatives: [] });
      altStarts.push(j + 1);
      maxDepth = Math.max(maxDepth, stack.length - 1);
      i = j;
      continue;
    }
    if (c === "|") {
      const frame = stack[stack.length - 1];
      frame.alternatives.push(src.slice(altStarts[altStarts.length - 1], i));
      altStarts[altStarts.length - 1] = i + 1;
      continue;
    }
    if (c === ")") {
      const frame = stack.pop();
      const start = altStarts.pop() ?? i;
      if (!frame) return ["unbalanced parentheses"];
      if (frame.alternatives.length) frame.alternatives.push(src.slice(start, i));
      const parent = stack[stack.length - 1];
      const q = quantifierAt(i + 1);
      if (q) {
        if (q[1]) {
          unbounded += 1;
          if (frame.quantified) return ["nested quantifiers (catastrophic backtracking risk)"];
          const alts = frame.alternatives;
          if (alts.length && (alts.some((a) => a === "") || new Set(alts).size !== alts.length)) return ["quantified group with empty or repeated alternatives"];
        }
        if (parent) parent.quantified = parent.quantified || frame.quantified || q[1];
        i += q[0];
      } else if (parent) parent.quantified = parent.quantified || frame.quantified;
      continue;
    }
    const q = quantifierAt(i);
    if (q) {
      if (q[1]) { unbounded += 1; stack[stack.length - 1].quantified = true; }
      i += q[0] - 1;
    }
  }
  if (stack.length !== 1) return ["unbalanced parentheses"];
  if (maxDepth > RULES_LIMITS.maxGroupDepth) return ["groups nested too deeply"];
  if (unbounded > RULES_LIMITS.maxUnboundedQuantifiers) return ["too many unbounded quantifiers"];
  return [];
}

// ---------- CSS selectors ----------

const SELECTOR_CHARS = /^[A-Za-z0-9 _\-#.,:>+~*=[\]()'"^$|]+$/;
const PSEUDOS = new Set(["not", "is", "where", "has", "first-child", "last-child", "only-child", "nth-child", "nth-last-child", "nth-of-type", "first-of-type", "last-of-type", "only-of-type", "empty", "checked", "disabled", "enabled", "required"]);

/** Splits a selector list at top-level commas (commas inside quotes, [] or () stay). */
export function splitSelectorList(selector: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote = "";
  let start = 0;
  for (let i = 0; i < selector.length; i += 1) {
    const c = selector[i];
    if (quote) { if (c === quote) quote = ""; continue; }
    if (c === "'" || c === '"') quote = c;
    else if (c === "[" || c === "(") depth += 1;
    else if (c === "]" || c === ")") depth -= 1;
    else if (c === "," && depth === 0) { parts.push(selector.slice(start, i).trim()); start = i + 1; }
  }
  parts.push(selector.slice(start).trim());
  return parts;
}

/**
 * Problems with a CSS selector list, or []. Checked without a DOM: a strict character allow-list (no braces,
 * semicolons, backslashes, "<", "@" or "/"), balanced brackets/parentheses/quotes, known pseudo-classes only, no
 * pseudo-elements, a length cap and a cap on the number of comma-separated parts. The page engine still wraps every
 * querySelectorAll in try/catch.
 */
export function selectorProblems(selector: unknown): string[] {
  if (typeof selector !== "string") return ["must be a string"];
  const s = selector.trim();
  if (!s) return ["must not be empty"];
  if (s.length > RULES_LIMITS.maxSelectorLength) return [`longer than ${RULES_LIMITS.maxSelectorLength} characters`];
  if (!SELECTOR_CHARS.test(s)) return ["contains characters that are not allowed in a selector"];
  let depthSquare = 0;
  let depthParen = 0;
  let quote = "";
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    if (quote) { if (c === quote) quote = ""; continue; }
    if (c === "'" || c === '"') { if (!depthSquare) return ["quotes outside an attribute selector"]; quote = c; continue; }
    if (c === "[") { if (depthSquare) return ["nested ["]; depthSquare += 1; }
    else if (c === "]") { depthSquare -= 1; if (depthSquare < 0) return ["unbalanced ]"]; }
    else if (c === "(") depthParen += 1;
    else if (c === ")") { depthParen -= 1; if (depthParen < 0) return ["unbalanced )"]; }
    else if (c === ":" && !depthSquare) {
      if (s[i + 1] === ":") return ["pseudo-elements are not allowed"];
      const name = /^[a-z-]+/.exec(s.slice(i + 1))?.[0] ?? "";
      if (!PSEUDOS.has(name)) return [`pseudo-class :${name || "?"} is not allowed`];
    }
  }
  if (quote) return ["unterminated quote"];
  if (depthSquare || depthParen) return ["unbalanced brackets"];
  const parts = splitSelectorList(s);
  if (parts.some((p) => !p)) return ["empty selector in the list"];
  if (parts.length > RULES_LIMITS.maxSelectorParts) return [`more than ${RULES_LIMITS.maxSelectorParts} selectors in the list`];
  if (parts.some((p) => /^[>+~]|[>+~]$/.test(p))) return ["dangling combinator"];
  return [];
}

// ---------- phrases ----------

function phraseProblems(value: unknown, allowWhole: boolean): string[] {
  if (typeof value !== "string") return ["must be a string"];
  const phrase = allowWhole && value.startsWith("=") ? value.slice(1) : value;
  if (!phrase || phrase.length > RULES_LIMITS.maxPhraseLength) return [`must be 1-${RULES_LIMITS.maxPhraseLength} characters`];
  if (!PHRASE.test(phrase)) return ["must be lowercase words (a-z, 0-9) separated by single spaces"];
  return [];
}

// ---------- the bundle ----------

function byteLength(text: string): number {
  return typeof TextEncoder !== "undefined" ? new TextEncoder().encode(text).length : text.length * 3;
}

/** Strict schema check of a rules bundle (a parsed object or the raw JSON text). Never throws. */
export function validateRules(json: unknown): RulesValidation {
  const errors: string[] = [];
  let value = json;
  if (typeof json === "string") {
    if (byteLength(json) > RULES_LIMITS.maxBytes) return { ok: false, errors: [`bundle is larger than ${RULES_LIMITS.maxBytes} bytes`] };
    try { value = JSON.parse(json); } catch { return { ok: false, errors: ["bundle is not valid JSON"] }; }
  } else {
    let text: string | undefined;
    try { text = JSON.stringify(json); } catch { return { ok: false, errors: ["bundle cannot be serialised"] }; }
    if (text === undefined) return { ok: false, errors: ["bundle must be an object"] };
    if (byteLength(text) > RULES_LIMITS.maxBytes) return { ok: false, errors: [`bundle is larger than ${RULES_LIMITS.maxBytes} bytes`] };
  }
  if (!isPlainObject(value)) return { ok: false, errors: ["bundle must be an object"] };
  const b = value;
  for (const key of Object.keys(b)) if (!TOP_KEYS.has(key)) errors.push(`unknown key "${key.slice(0, 40)}"`);

  if (b.schema !== 1) errors.push("schema must be 1");
  const vm = typeof b.version === "string" ? VERSION.exec(b.version) : null;
  if (!vm) errors.push('version must look like "2026.11.26-1"');
  else if (Number(vm[2]) < 1 || Number(vm[2]) > 12 || Number(vm[3]) < 1 || Number(vm[3]) > 31) errors.push("version has an impossible date");
  if (typeof b.issuedAt !== "string" || b.issuedAt.length > 40 || !ISO.test(b.issuedAt) || !Number.isFinite(Date.parse(b.issuedAt))) errors.push("issuedAt must be an ISO 8601 date");

  const list = (key: string, max: number): unknown[] => {
    const v = b[key];
    if (!Array.isArray(v)) { errors.push(`${key} must be an array`); return []; }
    if (v.length > max) { errors.push(`${key} has more than ${max} entries`); return []; }
    return v;
  };
  const exactKeys = (where: string, item: unknown, required: string[], optional: string[] = []): item is Record<string, unknown> => {
    if (!isPlainObject(item)) { errors.push(`${where} must be an object`); return false; }
    const allowed = new Set([...required, ...optional]);
    for (const k of Object.keys(item)) if (!allowed.has(k)) errors.push(`${where}: unknown key "${k.slice(0, 40)}"`);
    for (const k of required) if (!(k in item)) errors.push(`${where}: missing "${k}"`);
    return true;
  };

  list("atsHosts", RULES_LIMITS.maxAtsHosts).forEach((item, i) => {
    const where = `atsHosts[${i}]`;
    if (!exactKeys(where, item, ["system", "pattern"])) return;
    if (typeof item.system !== "string" || !NAME.test(item.system)) errors.push(`${where}.system must be a short lowercase name`);
    for (const p of regexProblems(item.pattern, "end")) errors.push(`${where}.pattern ${p}`);
  });
  list("atsMarkers", RULES_LIMITS.maxAtsMarkers).forEach((item, i) => {
    const where = `atsMarkers[${i}]`;
    if (!exactKeys(where, item, ["system", "selector"])) return;
    if (typeof item.system !== "string" || !NAME.test(item.system)) errors.push(`${where}.system must be a short lowercase name`);
    for (const p of selectorProblems(item.selector)) errors.push(`${where}.selector ${p}`);
  });
  const seenPortals = new Set<string>();
  list("portals", RULES_LIMITS.maxPortals).forEach((item, i) => {
    const where = `portals[${i}]`;
    if (!exactKeys(where, item, ["portal", "hostPattern"], [...PORTAL_KEYS].filter((k) => k !== "portal" && k !== "hostPattern"))) return;
    if (typeof item.portal !== "string" || !NAME.test(item.portal)) errors.push(`${where}.portal must be a short lowercase name`);
    else if (seenPortals.has(item.portal)) errors.push(`${where}.portal "${item.portal}" is listed twice`);
    else seenPortals.add(item.portal);
    for (const p of regexProblems(item.hostPattern, "end")) errors.push(`${where}.hostPattern ${p}`);
    if (item.pathPattern !== undefined) for (const p of regexProblems(item.pathPattern, "start")) errors.push(`${where}.pathPattern ${p}`);
    for (const key of PORTAL_SELECTORS) if (item[key] !== undefined) for (const p of selectorProblems(item[key])) errors.push(`${where}.${key} ${p}`);
  });

  const synonyms = b.questionSynonyms;
  if (!isPlainObject(synonyms)) errors.push("questionSynonyms must be an object");
  else {
    const keys = Object.keys(synonyms);
    if (keys.length > RULES_LIMITS.maxSynonymKeys) errors.push(`questionSynonyms has more than ${RULES_LIMITS.maxSynonymKeys} keys`);
    else for (const key of keys) {
      if (!SYNONYM_KEY.test(key)) { errors.push(`questionSynonyms key "${key.slice(0, 40)}" must be a lowercase name`); continue; }
      const phrases = synonyms[key];
      if (!Array.isArray(phrases) || !phrases.length || phrases.length > RULES_LIMITS.maxPhrasesPerKey) { errors.push(`questionSynonyms.${key} must list 1-${RULES_LIMITS.maxPhrasesPerKey} phrases`); continue; }
      phrases.forEach((p, i) => { for (const e of phraseProblems(p, false)) errors.push(`questionSynonyms.${key}[${i}] ${e}`); });
    }
  }
  if (b.sensitiveQuestions !== undefined) {
    const s = b.sensitiveQuestions;
    if (!Array.isArray(s) || s.length > RULES_LIMITS.maxSensitive) errors.push(`sensitiveQuestions must be an array of at most ${RULES_LIMITS.maxSensitive} phrases`);
    else s.forEach((p, i) => { for (const e of phraseProblems(p, true)) errors.push(`sensitiveQuestions[${i}] ${e}`); });
  }

  if (errors.length) return { ok: false, errors: errors.slice(0, 50) };
  return { ok: true, bundle: clone(b as unknown as RulesData), errors: [] };
}

/** A deep copy holding only the known fields (so later mutation of the input cannot change a validated bundle). */
function clone(b: RulesData): RulesData {
  const portals = b.portals.map((p) => {
    const out: RulesPortal = { portal: p.portal, hostPattern: p.hostPattern };
    for (const key of ["pathPattern", ...PORTAL_SELECTORS] as const) if (p[key] !== undefined) out[key] = p[key];
    return out;
  });
  const questionSynonyms: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(b.questionSynonyms)) questionSynonyms[k] = [...v];
  return {
    schema: 1, version: b.version, issuedAt: b.issuedAt,
    atsHosts: b.atsHosts.map((h) => ({ system: h.system, pattern: h.pattern })),
    atsMarkers: b.atsMarkers.map((m) => ({ system: m.system, selector: m.selector })),
    portals, questionSynonyms,
    ...(b.sensitiveQuestions ? { sensitiveQuestions: [...b.sensitiveQuestions] } : {}),
  };
}

// ---------- merge ----------

/** Entries of `over` replace every `base` entry with the same key, at the first such position; new keys go last. */
function overrideByKey<T>(base: T[], over: T[], key: (item: T) => string): T[] {
  const overKeys = new Set(over.map(key));
  const emitted = new Set<string>();
  const out: T[] = [];
  for (const item of base) {
    const k = key(item);
    if (!overKeys.has(k)) { out.push(item); continue; }
    if (emitted.has(k)) continue;
    emitted.add(k);
    out.push(...over.filter((o) => key(o) === k));
  }
  for (const item of over) if (!emitted.has(key(item))) out.push(item);
  return out;
}

export interface RulesMerge { bundle: RulesData; usedRemote: boolean; errors: string[] }

/**
 * The bundled rules with a remote bundle laid over them: per ATS system (host patterns and markers separately),
 * per portal and per synonym key the remote entries win; everything else stays bundled. Sensitive phrases are the
 * union of both (remote rules can only make more questions sensitive). An invalid or missing remote bundle leaves
 * the bundled rules unchanged.
 */
export function mergeRulesDetailed(bundled: RulesData, remote: unknown): RulesMerge {
  if (remote === undefined || remote === null) return { bundle: bundled, usedRemote: false, errors: [] };
  const checked = validateRules(remote);
  if (!checked.ok || !checked.bundle) return { bundle: bundled, usedRemote: false, errors: checked.errors };
  const r = checked.bundle;
  const sensitive = [...new Set([...(bundled.sensitiveQuestions ?? []), ...(r.sensitiveQuestions ?? [])])];
  return {
    usedRemote: true,
    errors: [],
    bundle: {
      schema: 1,
      version: r.version,
      issuedAt: r.issuedAt,
      atsHosts: overrideByKey(bundled.atsHosts, r.atsHosts, (h) => h.system),
      atsMarkers: overrideByKey(bundled.atsMarkers, r.atsMarkers, (m) => m.system),
      portals: overrideByKey(bundled.portals, r.portals, (p) => p.portal),
      questionSynonyms: { ...bundled.questionSynonyms, ...r.questionSynonyms },
      ...(sensitive.length ? { sensitiveQuestions: sensitive } : {}),
    },
  };
}

export function mergeRules(bundled: RulesData, remote: unknown): RulesData {
  return mergeRulesDetailed(bundled, remote).bundle;
}

// ---------- storage cache entry (written by the background, read by the page engine) ----------

/** chrome.storage.local[RULES_CACHE_KEY]. `bundle` is the remote bundle as served (validated again before use). */
export interface RulesCacheEntry {
  bundle?: unknown;
  /** Version of `bundle`. */
  version?: string;
  etag?: string;
  /** ms epoch of the last successful download (200 or 304). */
  fetchedAt?: number;
  /** ms epoch of the last attempt, successful or not (the 6-hour throttle counts from here). */
  checkedAt: number;
  /** Short reason of the last failed attempt; the previous good bundle is kept. */
  error?: string;
}
