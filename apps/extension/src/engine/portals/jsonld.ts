// schema.org JobPosting in JSON-LD (used by most career sites and many portals). Pure: works on the raw
// <script type="application/ld+json"> texts; only JSON.parse is used, never eval.

export interface LdPosting {
  title: string;
  company: string;
  locations: string[];
  description: string;
  salary?: string;
  remote: boolean;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", rsquo: "’", lsquo: "‘", hellip: "…", bull: "•", rupee: "₹" };

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (whole, code: string) => {
    if (code[0] === "#") {
      const n = code[1].toLowerCase() === "x" ? Number.parseInt(code.slice(2), 16) : Number.parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : whole;
    }
    return ENTITIES[code.toLowerCase()] ?? whole;
  });
}

/** Squashes whitespace on each line and drops blank runs. */
export function tidy(text: string): string {
  return text.split("\n").map((l) => l.replace(/[ \t \r\f\v]+/g, " ").trim()).filter((l, i, all) => l || (i > 0 && all[i - 1])).join("\n").trim();
}

/** Job description HTML (possibly escaped once more, as some sites do) → readable text with bullets. */
export function htmlToText(html: string): string {
  let s = html ?? "";
  if (!/<[a-z!/]/i.test(s) && /&lt;\/?[a-z]/i.test(s)) s = decodeEntities(s);
  s = s
    .replace(/<(script|style|template)[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<li[^>]*>/gi, "\n• ")
    .replace(/<\/(p|div|li|ul|ol|h[1-6]|tr|section|article)\s*>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  // One line per paragraph / bullet: no blank lines.
  return tidy(decodeEntities(s)).replace(/\n{2,}/g, "\n");
}

/** Raw JSON-LD script bodies in an HTML string (for snapshots taken without a DOM). */
export function jsonLdFromHtml(html: string): string[] {
  const out: string[] = [];
  const re = /<script\b[^>]*\btype\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script\s*>/gi;
  for (let m = re.exec(html); m; m = re.exec(html)) out.push(m[1]);
  return out;
}

/** Parses one JSON-LD block, tolerating HTML comment / CDATA wrappers and raw control characters in strings. */
export function parseJsonLd(text: string): unknown {
  const body = (text ?? "").replace(/^\s*(<!--|\/\/\s*<!\[CDATA\[|<!\[CDATA\[)/, "").replace(/(-->|\/\/\s*\]\]>|\]\]>)\s*$/, "").trim().replace(/;\s*$/, "");
  if (!body || body.length > 500_000) return undefined;
  try { return JSON.parse(body); } catch { /* try once more below */ }
  // eslint-disable-next-line no-control-regex
  try { return JSON.parse(body.replace(/[\u0000-\u001f]+/g, " ")); } catch { return undefined; }
}

const isPosting = (node: Record<string, unknown>) => {
  const t = node["@type"];
  const types = Array.isArray(t) ? t : [t];
  return types.some((x) => typeof x === "string" && /(^|[/:])JobPosting$/.test(x));
};

/** The first JobPosting node in a parsed JSON-LD value (top level, arrays, @graph, mainEntity). */
export function findJobPosting(value: unknown, depth = 0): Record<string, unknown> | undefined {
  if (depth > 5 || !value || typeof value !== "object") return undefined;
  if (Array.isArray(value)) {
    for (const v of value) { const hit = findJobPosting(v, depth + 1); if (hit) return hit; }
    return undefined;
  }
  const node = value as Record<string, unknown>;
  if (isPosting(node)) return node;
  for (const key of ["@graph", "mainEntity", "mainEntityOfPage", "itemListElement", "item"]) {
    const hit = findJobPosting(node[key], depth + 1);
    if (hit) return hit;
  }
  return undefined;
}

const str = (v: unknown): string => (typeof v === "string" ? tidy(decodeEntities(v)).replace(/\n/g, " ") : typeof v === "number" ? String(v) : "");
const nameOf = (v: unknown): string => {
  if (Array.isArray(v)) return nameOf(v[0]);
  if (v && typeof v === "object") return str((v as Record<string, unknown>).name);
  return str(v);
};

function placeOf(place: unknown): { locality: string; region: string; country: string } | undefined {
  if (!place || typeof place !== "object") return typeof place === "string" && place.trim() ? { locality: str(place), region: "", country: "" } : undefined;
  const p = place as Record<string, unknown>;
  const address = p.address;
  if (typeof address === "string") return address.trim() ? { locality: str(address), region: "", country: "" } : undefined;
  const a = (address && typeof address === "object" ? address : p) as Record<string, unknown>;
  const out = { locality: str(a.addressLocality), region: str(a.addressRegion), country: nameOf(a.addressCountry) };
  if (!out.locality && !out.region && !out.country) { const n = str(p.name); return n ? { locality: n, region: "", country: "" } : undefined; }
  return out;
}

/** Indian digit grouping for INR (12,00,000), western grouping otherwise. */
export function formatAmount(n: number, currency: string): string {
  const fixed = Number.isInteger(n) ? String(Math.abs(n)) : Math.abs(n).toFixed(2);
  const [int, frac] = fixed.split(".");
  let grouped: string;
  if (currency === "INR" && int.length > 3) {
    const head = int.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ",");
    grouped = `${head},${int.slice(-3)}`;
  } else grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${n < 0 ? "-" : ""}${grouped}${frac ? `.${frac}` : ""}`;
}

const UNITS: Record<string, string> = { YEAR: "per year", MONTH: "per month", WEEK: "per week", DAY: "per day", HOUR: "per hour" };

export function salaryOf(base: unknown): string | undefined {
  if (!base || typeof base !== "object") return typeof base === "string" && base.trim() ? str(base) : typeof base === "number" ? String(base) : undefined;
  const b = base as Record<string, unknown>;
  const currency = str(b.currency).toUpperCase();
  const value = b.value;
  let min: number | undefined;
  let max: number | undefined;
  let unit = str(b.unitText);
  const num = (v: unknown) => (typeof v === "number" ? v : typeof v === "string" && /^\s*\d[\d,]*(\.\d+)?\s*$/.test(v) ? Number(v.replace(/,/g, "")) : undefined);
  if (value && typeof value === "object") {
    const q = value as Record<string, unknown>;
    min = num(q.minValue) ?? num(q.value);
    max = num(q.maxValue);
    unit = str(q.unitText) || unit;
  } else min = num(value);
  if (min === undefined && max === undefined) return undefined;
  const amount = (n: number) => formatAmount(n, currency);
  const range = min !== undefined && max !== undefined && max !== min ? `${amount(min)}–${amount(max)}` : amount((min ?? max)!);
  const per = UNITS[unit.toUpperCase()] ?? (unit ? `per ${unit.toLowerCase()}` : "");
  return [currency, range, per].filter(Boolean).join(" ");
}

/** The JobPosting fields from the page's JSON-LD blocks, or undefined when none has a usable posting. */
export function postingFromJsonLd(blocks: string[]): LdPosting | undefined {
  for (const block of blocks) {
    const node = findJobPosting(parseJsonLd(block));
    if (!node) continue;
    const places = (Array.isArray(node.jobLocation) ? node.jobLocation : node.jobLocation !== undefined ? [node.jobLocation] : []).map(placeOf).filter((p): p is NonNullable<typeof p> => Boolean(p));
    const remote = /telecommute|remote/i.test(String(node.jobLocationType ?? ""));
    let locations = places.length === 1
      ? [[places[0].locality, places[0].region].filter(Boolean).join(", ") || places[0].country]
      : places.map((p) => p.locality || p.region || p.country);
    if (remote) {
      const where = (Array.isArray(node.applicantLocationRequirements) ? node.applicantLocationRequirements : [node.applicantLocationRequirements]).map(nameOf).filter(Boolean);
      locations = [...locations, where.length ? `Remote (${where.join(", ")})` : "Remote"];
    }
    const posting: LdPosting = {
      title: str(node.title) || str(node.name),
      company: nameOf(node.hiringOrganization),
      locations: [...new Set(locations.filter(Boolean))],
      description: typeof node.description === "string" ? htmlToText(node.description) : "",
      salary: salaryOf(node.baseSalary ?? node.estimatedSalary),
      remote,
    };
    if (posting.title || posting.description) return posting;
  }
  return undefined;
}
