// Public job-board APIs that companies publish for exactly this purpose (no sign-in, no scraping).
// A "source" is a board kind plus the company's board name, e.g. greenhouse/figma, lever/plaid, ashby/notion.

export type BoardKind = "greenhouse" | "lever" | "ashby";
export const BOARD_KINDS: readonly BoardKind[] = ["greenhouse", "lever", "ashby"];
export const SLUG = /^[a-z0-9][a-z0-9._-]{0,79}$/i;
export const MAX_JOBS_PER_BOARD = 500;
const MAX_DESCRIPTION = 20_000;

export interface BoardJob { externalId: string; title: string; company: string; location: string; url: string; description: string; postedAt?: string }

export function boardUrl(kind: BoardKind, slug: string): string {
  const s = encodeURIComponent(slug);
  if (kind === "greenhouse") return `https://boards-api.greenhouse.io/v1/boards/${s}/jobs?content=true`;
  if (kind === "lever") return `https://api.lever.co/v0/postings/${s}?mode=json`;
  return `https://api.ashbyhq.com/posting-api/job-board/${s}?includeCompensation=false`;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'" };
/** Job descriptions arrive as (sometimes entity-escaped) HTML; keep readable plain text only. */
export function htmlToText(html: string): string {
  const decode = (s: string) => s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") { const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : " "; }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
  const once = decode(html); // Greenhouse double-escapes: &lt;p&gt;
  return decode(once
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<\s*(br|\/p|\/li|\/h[1-6]|\/div)\s*\/?>/gi, "\n")
    .replace(/<li[^>]*>/gi, "• ")
    .replace(/<[^>]+>/g, " "))
    .replace(/[ \t\f\v]+/g, " ").replace(/\s*\n\s*/g, "\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, MAX_DESCRIPTION);
}

const titleCase = (slug: string) => slug.replace(/[-_.]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
const str = (v: unknown) => (typeof v === "string" ? v : "");
const dateOrUndefined = (v: unknown) => {
  const d = typeof v === "number" ? new Date(v) : typeof v === "string" ? new Date(v) : undefined;
  return d && !Number.isNaN(d.getTime()) ? d.toISOString() : undefined;
};
const httpUrl = (v: unknown) => { const s = str(v); return /^https:\/\//i.test(s) ? s : ""; };

/** Turns a board API response into jobs. Unknown shapes give an empty list; entries without a title or https link are dropped. */
export function parseBoard(kind: BoardKind, slug: string, body: unknown): BoardJob[] {
  const company = titleCase(slug);
  let jobs: BoardJob[] = [];
  if (kind === "greenhouse") {
    const list = (body as { jobs?: unknown[] })?.jobs;
    jobs = (Array.isArray(list) ? list : []).map((j) => {
      const r = j as Record<string, unknown>;
      return { externalId: String(r.id ?? ""), title: str(r.title), company: str(r.company_name) || company, location: str((r.location as Record<string, unknown>)?.name),
        url: httpUrl(r.absolute_url), description: htmlToText(str(r.content)), postedAt: dateOrUndefined(r.first_published ?? r.updated_at) };
    });
  } else if (kind === "lever") {
    jobs = (Array.isArray(body) ? body : []).map((j) => {
      const r = j as Record<string, unknown>;
      const cats = (r.categories ?? {}) as Record<string, unknown>;
      return { externalId: str(r.id), title: str(r.text), company, location: str(cats.location) || (Array.isArray(cats.allLocations) ? cats.allLocations.filter((x) => typeof x === "string").join(", ") : ""),
        url: httpUrl(r.hostedUrl), description: (str(r.descriptionPlain) || htmlToText(str(r.description))).slice(0, MAX_DESCRIPTION), postedAt: dateOrUndefined(r.createdAt) };
    });
  } else {
    const list = (body as { jobs?: unknown[] })?.jobs;
    jobs = (Array.isArray(list) ? list : []).filter((j) => (j as Record<string, unknown>).isListed !== false).map((j) => {
      const r = j as Record<string, unknown>;
      return { externalId: str(r.id), title: str(r.title), company, location: [str(r.location), r.isRemote === true ? "Remote" : ""].filter(Boolean).join(" · "),
        url: httpUrl(r.jobUrl), description: (str(r.descriptionPlain) || htmlToText(str(r.descriptionHtml))).slice(0, MAX_DESCRIPTION), postedAt: dateOrUndefined(r.publishedAt) };
    });
  }
  return jobs.filter((j) => j.externalId && j.title && j.url).slice(0, MAX_JOBS_PER_BOARD).map((j) => ({ ...j, title: j.title.slice(0, 300), company: j.company.slice(0, 200), location: j.location.slice(0, 300) }));
}

export async function fetchBoard(kind: BoardKind, slug: string, doFetch: typeof fetch = fetch): Promise<BoardJob[]> {
  const res = await doFetch(boardUrl(kind, slug), { headers: { accept: "application/json", "user-agent": "rezume-job-filler" }, signal: AbortSignal.timeout(15_000) });
  if (res.status === 404) throw new Error(`No ${kind} job board named “${slug}”.`);
  if (!res.ok) throw new Error(`The ${kind} board answered ${res.status}.`);
  const text = await res.text();
  if (text.length > 15_000_000) throw new Error("The job board response is too large.");
  return parseBoard(kind, slug, JSON.parse(text));
}
