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
      pages.push(content.items.map((item) => "str" in item ? item.str : "").join(" "));
    }
    return pages.join("\n\n");
  }
  throw new Error("Import a PDF, DOCX, or plain-text file.");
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

/** Conservative local extraction: keeps uncertain text visible rather than inventing structured facts. */
export function profileDraftFromText(text: string): ResumeProfile {
  const profile = createEmptyProfile();
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  profile.contact.fullName = detectName(lines);
  profile.contact.email = text.match(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/)?.[0];
  profile.contact.phone = detectPhone(text);
  const found = detectLinks(text);
  profile.contact.links = found.links;
  if (found.website) profile.contact.website = found.website;
  const headingPattern = /^(summary|profile|objective|experience|employment|work history|education|skills|certifications|projects)\s*:?[\s]*$/i;
  let section = "summary";
  const buckets: Record<string, string[]> = { summary: [], experience: [], education: [], skills: [], certifications: [], projects: [] };
  for (const line of lines.slice(1)) {
    const heading = line.match(headingPattern)?.[1]?.toLowerCase();
    if (heading) {
      section = heading.includes("experience") || heading.includes("employment") || heading.includes("work") ? "experience"
        : heading.includes("education") ? "education" : heading.includes("skill") ? "skills"
          : heading.includes("certification") ? "certifications" : heading.includes("project") ? "projects" : "summary";
      continue;
    }
    if (section === "skills") {
      buckets.skills.push(...line.split(/[,;|•]/).map((part) => part.trim()).filter(Boolean));
    } else buckets[section].push(section === "experience" ? line : line.replace(BULLET_MARK, ""));
  }
  const summaryText = buckets.summary.join(" ").trim();
  if (summaryText) profile.summary = makeBullet(summaryText);
  profile.skills = [...new Set(buckets.skills)].map((name) => ({
    id: crypto.randomUUID(), name, sourceType: "import", sourceLabel: "Imported resume; review before use", confidence: "medium" as const,
  }));
  profile.experience = groupExperience(buckets.experience);
  profile.education = buckets.education.map((line) => ({ id: crypto.randomUUID(), institution: line }));
  profile.certifications = buckets.certifications.map((line) => ({ id: crypto.randomUUID(), name: line, sourceType: "import", sourceLabel: "Imported resume; review before use", confidence: "medium" as const }));
  profile.projects = buckets.projects.map((line) => ({ id: crypto.randomUUID(), name: line, sourceType: "import", sourceLabel: "Imported resume; review before use", confidence: "medium" as const }));
  return profile;
}
