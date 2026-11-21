import * as mammoth from "mammoth";
import { getDocument, GlobalWorkerOptions } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import type { ResumeProfile, ResumeBullet } from "@rezume/contracts";
import { createEmptyProfile } from "./storage";

GlobalWorkerOptions.workerSrc = workerUrl;

const MAX_BYTES = 12 * 1024 * 1024;

export async function extractResumeText(file: File): Promise<string> {
  if (file.size > MAX_BYTES) throw new Error("Choose a file smaller than 12 MB.");
  const extension = file.name.split(".").pop()?.toLowerCase();
  if (extension === "txt" || file.type === "text/plain") return file.text();
  const buffer = await file.arrayBuffer();
  if (extension === "docx" || file.type.includes("wordprocessingml")) {
    const result = await mammoth.extractRawText({ arrayBuffer: buffer });
    return result.value;
  }
  if (extension === "pdf" || file.type === "application/pdf") {
    const pdf = await getDocument({ data: new Uint8Array(buffer) }).promise;
    const pages: string[] = [];
    for (let pageNo = 1; pageNo <= pdf.numPages; pageNo += 1) {
      const page = await pdf.getPage(pageNo);
      const content = await page.getTextContent();
      const annotations = await page.getAnnotations().catch(() => []) as PdfLinkAnnotation[];
      pages.push(pdfItemsToText(content.items.filter((item) => "str" in item) as unknown as PdfTextItem[], annotations));
    }
    return pages.join("\n\n");
  }
  throw new Error("Import a PDF, DOCX, or plain-text file.");
}

export interface PdfTextItem { str: string; transform: number[]; width: number; height: number; hasEOL?: boolean }
export interface PdfLinkAnnotation { subtype?: string; url?: string; rect?: number[] }

/**
 * Rebuilds reading order from positioned PDF text: a new line when the baseline moves, a tab for wide
 * horizontal gaps (right-aligned dates/locations), and the target of clickable links after their text,
 * e.g. "LinkedIn (https://linkedin.com/in/…)". Only URLs present in the file are used.
 */
export function pdfItemsToText(items: PdfTextItem[], annotations: PdfLinkAnnotation[] = []): string {
  const links = annotations.filter((a) => a.subtype === "Link" && a.url && a.rect && /^https?:\/\//i.test(a.url));
  const used = new Set<PdfLinkAnnotation>();
  let out = "";
  let lastY: number | undefined;
  let lastRight: number | undefined;
  for (const item of items) {
    const [, , , , x, y] = item.transform;
    const newLine = lastY !== undefined && Math.abs(y - lastY) > Math.max(2, (item.height || 10) * 0.4);
    if (newLine && !out.endsWith("\n")) out += "\n";
    // Whitespace-only items (PDF spacers) must not hide the gap before right-aligned text.
    if (!item.str.trim()) {
      if (item.hasEOL && !out.endsWith("\n")) { out += "\n"; lastRight = undefined; }
      lastY = y;
      continue;
    }
    else if (!newLine && lastRight !== undefined && item.str.trim()) {
      const gap = x - lastRight;
      if (gap > 18) out += "\t";
      else if (gap > 1 && !/\s$/.test(out) && !/^\s/.test(item.str)) out += " ";
    }
    out += item.str;
    const cx = x + (item.width || 0) / 2;
    const cy = y + (item.height || 0) / 2;
    const link = links.find((a) => !used.has(a) && cx >= a.rect![0] - 1 && cx <= a.rect![2] + 1 && cy >= a.rect![1] - 2 && cy <= a.rect![3] + 2);
    if (link && item.str.trim()) { used.add(link); out += ` (${link.url})`; }
    if (item.hasEOL && !out.endsWith("\n")) out += "\n";
    lastY = y;
    lastRight = x + (item.width || 0);
    if (out.endsWith("\n")) lastRight = undefined;
  }
  return out;
}

function makeBullet(text: string): ResumeBullet {
  const id = crypto.randomUUID();
  return { id, text, sourceFactIds: [id], sourceType: "import", sourceLabel: "Imported resume; review before use", confidence: "medium" };
}


const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DATE_TOKEN = String.raw`(?:(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?,?\s+)?\d{4}(?:[-/]\d{1,2})?|\d{1,2}[/]\d{4}`;
const RANGE_RE = new RegExp(String.raw`(${DATE_TOKEN})\s*(?:-|–|—|\bto\b)\s*(${DATE_TOKEN}|present|current|now|ongoing)`, "i");
const BULLET_MARK = /^\s*[•*\-–▪◦·]\s+/;

function normalizeDate(token: string): string | undefined {
  const t = token.trim().toLowerCase();
  let m = t.match(/^(\d{4})[-/](\d{1,2})$/);
  if (m) return +m[2] >= 1 && +m[2] <= 12 ? `${m[1]}-${m[2].padStart(2, "0")}` : undefined;
  m = t.match(/^(\d{1,2})\/(\d{4})$/);
  if (m) return +m[1] >= 1 && +m[1] <= 12 ? `${m[2]}-${m[1].padStart(2, "0")}` : undefined;
  m = t.match(/^([a-z]+)\.?,?\s+(\d{4})$/);
  if (m) {
    const idx = MONTHS.indexOf(m[1].slice(0, 3));
    return idx >= 0 ? `${m[2]}-${String(idx + 1).padStart(2, "0")}` : undefined;
  }
  return /^\d{4}$/.test(t) ? t : undefined;
}

interface RoleHeader { title: string; employer: string; startDate?: string; endDate?: string; current?: boolean }

function splitIdentity(text: string, allowComma: boolean): { title: string; employer: string } | undefined {
  const cleaned = text.replace(/[\s|,;:(–—-]+$/, "").replace(/^[\s|,;:)–—-]+/, "").trim();
  if (!cleaned) return undefined;
  const patterns: RegExp[] = [/\s+at\s+/i, /\s+[—–]\s+/, /\s+\|\s+/, /\s+-\s+/];
  if (allowComma) patterns.push(/,\s+/);
  for (const pattern of patterns) {
    const parts = cleaned.split(pattern).map((part) => part.trim()).filter(Boolean);
    if (parts.length === 2 && parts.every((part) => part.split(/\s+/).length <= 8)) return { title: parts[0], employer: parts[1] };
  }
  return { title: cleaned, employer: "" };
}

/** Returns a header only when the line looks like one; otherwise undefined (it is treated as a bullet). */
export function parseRoleHeader(rawLine: string): RoleHeader | undefined {
  if (BULLET_MARK.test(rawLine)) return undefined;
  const line = rawLine.trim();
  const range = line.match(RANGE_RE);
  if (range) {
    const startDate = normalizeDate(range[1]);
    const endRaw = range[2].toLowerCase();
    const isCurrent = /^(present|current|now|ongoing)$/.test(endRaw);
    const endDate = isCurrent ? undefined : normalizeDate(range[2]);
    const remainder = (line.slice(0, range.index) + " " + line.slice((range.index ?? 0) + range[0].length)).replace(/\s+/g, " ");
    const identity = splitIdentity(remainder, true) ?? { title: "", employer: "" };
    return { ...identity, startDate, endDate, ...(isCurrent ? { current: true } : {}) };
  }
  // No dates: only accept short, sentence-less "Title at Employer" / "Title — Employer" shapes.
  if (line.length > 80 || /[.!?]$/.test(line) || !/^[A-Z]/.test(line)) return undefined;
  if (!/\sat\s|\s[—–|]\s/i.test(line)) return undefined;
  const identity = splitIdentity(line, false);
  return identity && identity.employer ? identity : undefined;
}

function isDateOnly(line: string): RoleHeader | undefined {
  const header = parseRoleHeader(line);
  return header && !header.title && !header.employer ? header : undefined;
}

type ImportedRole = ResumeProfile["experience"][number];

/** Groups experience-section lines into roles: header lines start a role, other lines become its bullets. */
export function groupExperience(lines: string[]): ImportedRole[] {
  const roles: ImportedRole[] = [];
  let current: ImportedRole | undefined;
  for (const line of lines) {
    const dateOnly = current && !current.bullets.length && !current.startDate && !current.current ? isDateOnly(line) : undefined;
    if (current && dateOnly) {
      current.startDate = dateOnly.startDate;
      current.endDate = dateOnly.endDate;
      if (dateOnly.current) current.current = true;
      continue;
    }
    const header = parseRoleHeader(line);
    if (header) {
      current = { id: crypto.randomUUID(), title: header.title, employer: header.employer, bullets: [] };
      if (header.startDate) current.startDate = header.startDate;
      if (header.endDate) current.endDate = header.endDate;
      if (header.current) current.current = true;
      roles.push(current);
      continue;
    }
    const text = line.replace(BULLET_MARK, "").trim();
    if (!text) continue;
    if (!current) {
      current = { id: crypto.randomUUID(), title: "", employer: "", bullets: [] };
      roles.push(current);
    }
    current.bullets.push(makeBullet(text));
  }
  return roles;
}

const NAME_SEGMENT = /^[\p{Lu}][\p{L}'’.-]*(?:\s+[\p{L}][\p{L}'’.-]*){0,4}$/u;
const SECTION_WORD = /^(resume|curriculum vitae|cv|summary|profile|objective|experience|education|skills|contact)$/i;

/** Finds a likely name among the first lines, splitting "Name | email | phone" style headers. Returns "" when unsure. */
export function detectName(lines: string[]): string {
  for (const line of lines.slice(0, 4)) {
    for (const raw of line.split(/\s*[|•·,;]\s*|\s{3,}|\t/)) {
      const segment = raw.trim();
      if (!segment || segment.length > 60 || /[@\d/:]/.test(segment) || SECTION_WORD.test(segment)) continue;
      const words = segment.split(/\s+/);
      if (words.length >= 1 && words.length <= 5 && NAME_SEGMENT.test(segment)) return segment;
    }
  }
  return "";
}

/** First phone-like token with 9–15 digits that is not a year range such as "2020 - 2022". */
export function detectPhone(text: string): string | undefined {
  for (const match of text.match(/\+?\d[\d ().-]{7,}\d/g) ?? []) {
    const digits = match.replace(/\D/g, "");
    if (digits.length < 9 || digits.length > 15) continue;
    if (/^(19|20)\d{2}\s*[-–—]?\s*(19|20)\d{2}$/.test(match.trim())) continue;
    if (/^(19|20)\d{2}[-/.](0?[1-9]|1[0-2])\b/.test(match.trim())) continue;
    return match.trim();
  }
  return undefined;
}

const withScheme = (url: string) => (/^https?:\/\//i.test(url) ? url : `https://${url}`);

/** Extracts LinkedIn, GitHub and one other personal URL that appear verbatim in the resume text. */
export function detectLinks(text: string): { links: Array<{ label: string; url: string }>; website?: string } {
  const urls = [...new Set(text.match(/\b(?:https?:\/\/)?(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/[^\s|,;)]*)?/gi) ?? [])]
    .filter((url) => !/@/.test(url) && /[a-z]/i.test(url) && /\.[a-z]{2,}/i.test(url));
  const links: Array<{ label: string; url: string }> = [];
  const linkedin = urls.find((url) => /linkedin\.com\/(in|pub)\//i.test(url));
  const github = urls.find((url) => /github\.com\/[\w-]+/i.test(url));
  if (linkedin) links.push({ label: "LinkedIn", url: withScheme(linkedin.replace(/[.)]+$/, "")) });
  if (github) links.push({ label: "GitHub", url: withScheme(github.replace(/[.)]+$/, "")) });
  const other = urls.find((url) => url !== linkedin && url !== github && /^(https?:\/\/|www\.)/i.test(url));
  return { links, website: other ? withScheme(other.replace(/[.)]+$/, "")) : undefined };
}

type SectionKind = "summary" | "experience" | "education" | "skills" | "projects" | "certifications" | "custom";

const SECTION_HEADINGS: Array<[SectionKind, RegExp]> = [
  ["summary", /^(professional\s+)?(summary|profile|objective|about( me)?|career objective|overview)$/i],
  ["experience", /^((work|professional|relevant)\s+)?(experience|employment( history)?|work history|internships?)$/i],
  ["education", /^(education|academics?|academic (background|qualifications?)|qualifications?)$/i],
  ["skills", /^((technical|core|key)\s+)?skills( (&|and) (tools|technologies))?$|^technologies$|^tech stack$/i],
  ["projects", /^((academic|personal|key|selected)\s+)?projects$/i],
  ["certifications", /^(certifications?|certificates?|licen[cs]es( (&|and) certifications)?|courses)$/i],
  ["custom", /^(achievements?|awards?( (&|and) achievements)?|honou?rs|accomplishments|publications|volunteer(ing)?( experience)?|extra[- ]?curricular( activities)?|positions? of responsibility|leadership|activities|interests|hobbies|languages)$/i],
];

const IMPORT_LABEL = "Imported resume; review before use";
const clean = (line: string) => line.replace(/[\uE000-\uF8FF]/g, "").replace(/[ \u00A0]+/g, " ").replace(/ +,/g, ",").replace(/ *\t */g, "\t").trim();
const URL_IN_PARENS = /\s*\((https?:\/\/[^)\s]+)\)/g;
const stripUrls = (line: string) => line.replace(URL_IN_PARENS, "").trim();
const firstUrl = (line: string) => line.match(/\((https?:\/\/[^)\s]+)\)/)?.[1];

function headingKind(line: string): { kind: SectionKind; title: string } | undefined {
  const text = stripUrls(line).replace(/[:：]\s*$/, "").replace(/\t/g, " ").trim();
  if (!text || text.length > 45 || BULLET_MARK.test(text)) return undefined;
  for (const [kind, pattern] of SECTION_HEADINGS) if (pattern.test(text)) return { kind, title: text.replace(/\b\w/g, (c) => c.toUpperCase()) };
  return undefined;
}

/** Splits "Left\tRight" (right-aligned text in PDFs) into its two sides. */
function sides(line: string): [string, string] {
  const [left, ...rest] = line.split("\t");
  return [left.trim(), rest.join(" ").trim()];
}

/** Joins wrapped lines back onto their bullet. A line continues the previous bullet unless it looks like a new entry. */
function isContinuation(line: string, previous: string | undefined): boolean {
  if (!previous || BULLET_MARK.test(line) || line.includes("\t") || RANGE_RE.test(line) || / \| /.test(line)) return false;
  return /^[\p{Ll}(&,]/u.test(line) || !/[.!?:)]$/.test(previous) || line.length > 55;
}

/** Bullet-style lines (with wrapped continuations merged) from a block of section lines. */
function mergeBullets(lines: string[]): string[] {
  const items: string[] = [];
  let lastWasBullet = false;
  for (const line of lines) {
    if (BULLET_MARK.test(line)) { items.push(line.replace(BULLET_MARK, "").trim()); lastWasBullet = true; continue; }
    if (lastWasBullet && isContinuation(line, items[items.length - 1])) { items[items.length - 1] += ` ${line}`; continue; }
    items.push(line.trim());
    lastWasBullet = false;
  }
  return items.map((item) => item.replace(/[^\S\t]+/g, " ").trim()).filter(Boolean);
}

const TITLE_WORDS = /\b(intern(ship)?|engineer|developer|analyst|manager|lead|consultant|designer|scientist|associate|specialist|architect|administrator|officer|trainee|assistant|head|director|coordinator|executive|programmer|researcher|technician|representative|tester|teacher|tutor|fellow|founder|co-founder|volunteer|member|president|secretary)\b/i;

function parseDates(text: string): { startDate?: string; endDate?: string; current?: boolean } {
  const range = text.match(RANGE_RE);
  if (range) {
    const isCurrent = /^(present|current|now|ongoing)$/i.test(range[2]);
    return { startDate: normalizeDate(range[1]), ...(isCurrent ? { current: true } : { endDate: normalizeDate(range[2]) }) };
  }
  const single = text.match(new RegExp(`(${DATE_TOKEN})\\s*$`, "i"));
  return single ? { endDate: normalizeDate(single[1]) } : {};
}

/** Experience entries, supporting "Org\tLocation" + "Title\tDates" pairs (either order), single-line headers and wrapped bullets. */
function parseExperience(lines: string[]): ImportedRole[] {
  const roles: ImportedRole[] = [];
  let current: ImportedRole | undefined;
  let pending: { name: string; location: string } | undefined;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const lastBullet = current?.bullets[current.bullets.length - 1];
    if (BULLET_MARK.test(line)) {
      if (!current) { current = { id: crypto.randomUUID(), title: "", employer: "", bullets: [] }; roles.push(current); }
      current.bullets.push(makeBullet(stripUrls(line.replace(BULLET_MARK, ""))));
      continue;
    }
    if (lastBullet && isContinuation(line, lastBullet.text)) { lastBullet.text += ` ${stripUrls(line)}`; continue; }
    const [left, right] = sides(stripUrls(line));
    const dated = RANGE_RE.test(line) || (right && Object.keys(parseDates(right)).length > 0 && !/[a-z]{4,}/i.test(right.replace(new RegExp(DATE_TOKEN, "gi"), "")));
    if (dated) {
      const header = parseRoleHeader(left + " " + right) ?? { title: left, employer: "" };
      const dates = parseDates(right || line);
      let title = header.title || left;
      let employer = header.employer;
      let location: string | undefined;
      if (pending && !employer) {
        employer = pending.name;
        location = pending.location || undefined;
        if (TITLE_WORDS.test(pending.name) && !TITLE_WORDS.test(title)) [title, employer] = [pending.name, title];
      }
      current = { id: crypto.randomUUID(), title, employer, bullets: [], ...(location ? { location } : {}), ...dates };
      roles.push(current);
      pending = undefined;
      continue;
    }
    const inline = parseRoleHeader(line);
    if (inline && inline.employer) {
      current = { id: crypto.randomUUID(), title: inline.title, employer: inline.employer, bullets: [] };
      roles.push(current);
      continue;
    }
    // A short org/title line: either the first half of a two-line header, or the missing half of the previous one.
    if (left.length <= 70 && !/[.!?]$/.test(left)) {
      if (current && current.bullets.length === 0 && (!current.employer || !current.title)) {
        if (!current.employer) { current.employer = left; if (right && !current.location) current.location = right; }
        else current.title = left;
        if (TITLE_WORDS.test(current.employer) && !TITLE_WORDS.test(current.title)) [current.title, current.employer] = [current.employer, current.title];
        continue;
      }
      pending = { name: left, location: right };
      continue;
    }
    if (!current) { current = { id: crypto.randomUUID(), title: "", employer: "", bullets: [] }; roles.push(current); }
    current.bullets.push(makeBullet(stripUrls(line)));
  }
  if (pending) roles.push({ id: crypto.randomUUID(), title: TITLE_WORDS.test(pending.name) ? pending.name : "", employer: TITLE_WORDS.test(pending.name) ? "" : pending.name, bullets: [], ...(pending.location ? { location: pending.location } : {}) });
  return roles;
}

const SCHOOL_WORDS = /\b(university|universit[ée]|institute|college|school|academy|polytechnic|iit|nit|iiit|bits|vidyalaya|campus)\b/i;
const DEGREE_WORDS = /\b(bachelor|master|doctor|ph\.?\s?d|mba|bca|mca|b\.?\s?(tech|e|sc|s|a|com|ca)\b|m\.?\s?(tech|e|sc|s|a|ca|com)\b|diploma|associate|degree|high school|higher secondary|secondary|hsc|ssc|sslc|cbse|class (x|xii|10|12)|grade)\b/i;
const SCORE = /\b(c?gpa|percentage|score|marks)\s*[:\-]?\s*[\d.]+(\s*\/\s*[\d.]+)?%?|\b\d{2}(\.\d+)?\s?%/i;

type ImportedEducation = ResumeProfile["education"][number];

function parseEducation(lines: string[]): ImportedEducation[] {
  const entries: ImportedEducation[] = [];
  let current: ImportedEducation | undefined;
  const addDetail = (entry: ImportedEducation, detail: string) => { entry.details = entry.details ? `${entry.details}; ${detail}` : detail; };
  for (const raw of mergeBullets(lines.map(stripUrls))) {
    const [left, right] = sides(raw);
    const dates = parseDates(right || raw);
    const score = raw.match(SCORE)?.[0];
    const hasSchool = SCHOOL_WORDS.test(left);
    const hasDegree = DEGREE_WORDS.test(left);
    const withDates = (entry: ImportedEducation) => {
      if (dates.startDate) entry.startDate = dates.startDate;
      if (dates.endDate) entry.endDate = dates.endDate;
      if (dates.current) entry.endDate = "Present";
    };
    if (hasSchool && hasDegree) {
      const parts = left.replace(new RegExp(DATE_TOKEN, "gi"), "").split(/\s*[,;|]\s*|\s+[-–—]\s+/).filter(Boolean);
      const institution = parts.find((p) => SCHOOL_WORDS.test(p)) ?? left;
      const degree = parts.find((p) => DEGREE_WORDS.test(p) && p !== institution);
      current = { id: crypto.randomUUID(), institution, ...(degree ? { degree } : {}) };
      withDates(current);
      if (score) addDetail(current, score.trim());
      entries.push(current);
      continue;
    }
    if (hasSchool) {
      current = { id: crypto.randomUUID(), institution: left };
      if (right && !Object.keys(dates).length) addDetail(current, right);
      withDates(current);
      entries.push(current);
      continue;
    }
    if (hasDegree || score) {
      if (!current || current.degree) { current = { id: crypto.randomUUID(), institution: "" }; entries.push(current); }
      const degree = left.split(/\s*[;,|]\s*/)[0].replace(SCORE, "").trim();
      if (degree && DEGREE_WORDS.test(degree)) current.degree = degree; else if (degree) addDetail(current, degree);
      if (score) addDetail(current, score.trim());
      withDates(current);
      continue;
    }
    if (current) addDetail(current, raw.replace(/\t/g, " · ")); else { current = { id: crypto.randomUUID(), institution: left }; withDates(current); entries.push(current); }
  }
  return entries;
}

function parseSkills(lines: string[]): ResumeProfile["skills"] {
  const seen = new Set<string>();
  const skills: ResumeProfile["skills"] = [];
  for (const raw of mergeBullets(lines.map(stripUrls))) {
    const grouped = raw.match(/^([^:]{2,40}):\s*(.+)$/);
    const category = grouped?.[1].trim();
    for (const part of (grouped?.[2] ?? raw).split(/\s*[,;|•·]\s*|\t/)) {
      const name = part.replace(/^(and|&)\s+/i, "").replace(/[.]+$/, "").trim();
      if (!name || name.length > 40 || seen.has(name.toLowerCase())) continue;
      seen.add(name.toLowerCase());
      skills.push({ id: crypto.randomUUID(), name, ...(category ? { category } : {}), sourceType: "import", sourceLabel: IMPORT_LABEL, confidence: "medium" });
    }
  }
  return skills;
}

const LINK_WORDS = /^(github|gitlab|link|live|demo|code|source|website|repo|url)\b[\s:|-]*/i;

function parseProjects(lines: string[]): ResumeProfile["projects"] {
  const projects: ResumeProfile["projects"] = [];
  let current: (ResumeProfile["projects"][number] & { bullets: string[]; tech?: string }) | undefined;
  const flush = () => {
    if (!current) return;
    const { bullets, tech, ...project } = current;
    const details = [tech ? `Tech: ${tech}.` : "", ...bullets].filter(Boolean).join(" ");
    projects.push({ ...project, ...(details ? { details } : {}) });
  };
  let lastWasBullet = false;
  for (const line of lines) {
    if (BULLET_MARK.test(line)) {
      if (!current) current = { id: crypto.randomUUID(), name: "Project", sourceType: "import", sourceLabel: IMPORT_LABEL, confidence: "low", bullets: [] };
      current.bullets.push(stripUrls(line.replace(BULLET_MARK, "")));
      lastWasBullet = true;
      continue;
    }
    if (current && lastWasBullet && isContinuation(line, current.bullets[current.bullets.length - 1])) {
      current.bullets[current.bullets.length - 1] += ` ${stripUrls(line)}`;
      continue;
    }
    flush();
    lastWasBullet = false;
    const url = firstUrl(line);
    const [left, right] = sides(stripUrls(line));
    const [namePart, ...restParts] = left.split(/\s+\|\s+/);
    const rest = [...restParts, right].filter(Boolean).join(" ").replace(LINK_WORDS, "").replace(new RegExp(RANGE_RE.source, "i"), "").trim();
    current = { id: crypto.randomUUID(), name: namePart.trim(), sourceType: "import", sourceLabel: IMPORT_LABEL, confidence: "medium", bullets: [], ...(url ? { url } : {}), ...(rest ? { tech: rest.replace(/\s*,\s*/g, ", ") } : {}) };
  }
  flush();
  return projects;
}

function parseCertifications(lines: string[]): ResumeProfile["certifications"] {
  return mergeBullets(lines.map(stripUrls)).map((raw) => {
    const text = raw.replace(/\t/g, " ");
    const dates = parseDates(text);
    const withoutDate = text.replace(new RegExp(`\\s*[(,]?\\s*(${DATE_TOKEN})\\s*\\)?\\s*$`, "i"), "").trim();
    const split = withoutDate.match(/^(.*\S)(?:\s[-–—|]\s?|[-–—|]\s)\s*([^-–—|]{2,40})$/);
    return {
      id: crypto.randomUUID(), name: (split?.[1] ?? withoutDate).trim(), ...(split ? { issuer: split[2].trim() } : {}),
      ...(dates.endDate ? { date: dates.endDate } : {}), sourceType: "import" as const, sourceLabel: IMPORT_LABEL, confidence: "medium" as const,
    };
  });
}

/** Conservative local extraction: keeps uncertain text visible rather than inventing structured facts. */
export function profileDraftFromText(text: string): ResumeProfile {
  const profile = createEmptyProfile();
  const lines = text.split(/\r?\n/).map(clean).filter(Boolean);
  const plain = lines.map(stripUrls);
  profile.contact.fullName = detectName(plain);
  profile.contact.email = text.match(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/)?.[0];
  profile.contact.phone = detectPhone(plain.join("\n"));

  // Split into sections; everything before the first heading is the header block.
  const header: string[] = [];
  const sections: Array<{ kind: SectionKind; title: string; lines: string[] }> = [];
  for (const line of lines) {
    const heading = headingKind(line);
    if (heading) { sections.push({ ...heading, lines: [] }); continue; }
    (sections.length ? sections[sections.length - 1].lines : header).push(line);
  }

  // Links: personal links come from the header; LinkedIn/GitHub profile may also appear elsewhere.
  const headerLinks = detectLinks(header.join("\n"));
  const allLinks = detectLinks(text);
  const github = headerLinks.links.find((l) => l.label === "GitHub")
    ?? allLinks.links.filter((l) => l.label === "GitHub").find((l) => /github\.com\/[\w-]+\/?$/i.test(l.url));
  const linkedin = headerLinks.links.find((l) => l.label === "LinkedIn") ?? allLinks.links.find((l) => l.label === "LinkedIn");
  profile.contact.links = [linkedin, github].filter((l): l is { label: string; url: string } => Boolean(l));
  if (headerLinks.website) profile.contact.website = headerLinks.website;

  // Header extras: a short title line under the name becomes the headline; long prose becomes the summary.
  const headerRest = header.map(stripUrls).filter((line) => line !== profile.contact.fullName && !/@|\+?\d{3}[\d ().-]{6,}|\||linkedin|github/i.test(line));
  const headline = headerRest.find((line) => line.length <= 70 && !/[.!?]$/.test(line) && TITLE_WORDS.test(line));
  if (headline) profile.headline = headline;
  const headerProse = headerRest.filter((line) => line !== headline && line.length > 60).join(" ");

  for (const section of sections) {
    if (section.kind === "summary") {
      const summary = mergeBullets(section.lines.map(stripUrls)).join(" ");
      if (summary) profile.summary = makeBullet(profile.summary ? `${profile.summary.text} ${summary}` : summary);
    } else if (section.kind === "experience") profile.experience.push(...parseExperience(section.lines));
    else if (section.kind === "education") profile.education.push(...parseEducation(section.lines));
    else if (section.kind === "skills") profile.skills.push(...parseSkills(section.lines).filter((s) => !profile.skills.some((x) => x.name.toLowerCase() === s.name.toLowerCase())));
    else if (section.kind === "projects") profile.projects.push(...parseProjects(section.lines));
    else if (section.kind === "certifications") profile.certifications.push(...parseCertifications(section.lines));
    else {
      const items = mergeBullets(section.lines.map(stripUrls)).map(makeBullet);
      if (items.length) profile.customSections.push({ id: crypto.randomUUID(), title: section.title, items });
    }
  }
  if (!profile.summary && headerProse) profile.summary = makeBullet(headerProse);
  // Location: take it from the header if one line part looks like "City, Region".
  const locationPart = header.flatMap((line) => stripUrls(line).split(/\s*[|•·]\s*|\t/)).find((part) => /^[\p{Lu}][\p{L} .'-]+,\s*[\p{Lu}][\p{L} .'-]+$/u.test(part) && part.length <= 40 && !SCHOOL_WORDS.test(part));
  if (locationPart) profile.contact.location = locationPart;
  return profile;
}
