// Owner: Claude (extension UI half). Pure, deterministic pre-export checks.
// README §2: "Run a pre-export check for missing contact data, inconsistent dates,
// empty sections, overflow, and unreadable font sizes."
// This module never logs or transmits resume content.
import type { ResumeProfile } from "@rezume/contracts";

/** Mirrors `ResumeSectionKey` in features/resume/exporter.ts (Codex-owned); kept local so this module stays dependency-free. */
export type ExportSectionKey = "summary" | "experience" | "education" | "skills" | "projects" | "certifications";

export type CheckSeverity = "blocker" | "warning" | "info";

export interface PreExportIssue {
  id: string;
  severity: CheckSeverity;
  area: "contact" | "dates" | "sections" | "length" | "fonts" | "provenance";
  message: string;
  /** Profile entity the user should edit, when one applies. */
  targetId?: string;
}

export interface PreExportOptions {
  sectionOrder?: ExportSectionKey[];
  /** Font sizes (pt) the chosen template renders with. Defaults match the current PDF exporter. */
  fontSizes?: { body: number; contact: number; heading: number };
  /** Target page budget used for the overflow estimate. */
  maxPages?: number;
}

export interface PreExportResult {
  issues: PreExportIssue[];
  /** False when any blocker exists; the UI should require explicit acknowledgement before exporting. */
  ready: boolean;
  estimatedPages: number;
}

const DATE_PATTERN = /^\d{4}(?:-(?:0[1-9]|1[0-2]))?$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const MIN_BODY_PT = 10;
const MIN_ANY_PT = 8;
const LONG_BULLET_CHARS = 320;
// Rough letter-page model for the PDF exporter: 612x792pt, 48pt margins, 10pt body.
const CHARS_PER_LINE = 95;
const LINES_PER_PAGE = 46;

const DEFAULT_ORDER: ExportSectionKey[] = ["summary", "experience", "education", "skills", "projects", "certifications"];

function toMonthIndex(date: string): number | undefined {
  if (!DATE_PATTERN.test(date)) return undefined;
  const [year, month] = date.split("-");
  return Number(year) * 12 + (month ? Number(month) - 1 : 0);
}

function isUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

function sectionHasContent(profile: ResumeProfile, key: ExportSectionKey): boolean {
  switch (key) {
    case "summary": return Boolean(profile.headline?.trim() || profile.summary?.text.trim());
    case "experience": return profile.experience.some((entry) => entry.title.trim() || entry.employer.trim() || entry.bullets.some((b) => b.text.trim()));
    case "education": return profile.education.some((entry) => entry.institution.trim() || entry.degree?.trim());
    case "skills": return profile.skills.some((skill) => skill.name.trim());
    case "projects": return profile.projects.some((item) => item.name.trim());
    case "certifications": return profile.certifications.some((item) => item.name.trim());
  }
}

const SECTION_LABEL: Record<ExportSectionKey, string> = {
  summary: "Profile", experience: "Experience", education: "Education", skills: "Skills", projects: "Projects", certifications: "Certifications",
};

function estimateLines(profile: ResumeProfile, order: ExportSectionKey[]): number {
  const wrap = (text: string | undefined) => (text?.trim() ? Math.max(1, Math.ceil(text.length / CHARS_PER_LINE)) : 0);
  let lines = 4; // name + contact + spacing
  for (const key of order) {
    if (!sectionHasContent(profile, key)) continue;
    lines += 2; // heading + gap
    if (key === "summary") lines += wrap(profile.headline) + wrap(profile.summary?.text);
    if (key === "experience") for (const entry of profile.experience) lines += 1 + entry.bullets.reduce((sum, b) => sum + wrap(b.text), 0);
    if (key === "education") lines += profile.education.length;
    if (key === "skills") lines += profile.skills.length; // exporter writes one skill per line
    if (key === "projects") lines += profile.projects.reduce((sum, p) => sum + wrap(`${p.name} ${p.details ?? ""}`), 0);
    if (key === "certifications") lines += profile.certifications.length;
  }
  return lines;
}

export function runPreExportCheck(profile: ResumeProfile, options: PreExportOptions = {}): PreExportResult {
  const order = options.sectionOrder ?? DEFAULT_ORDER;
  const fonts = options.fontSizes ?? { body: 10, contact: 9, heading: 10 };
  const maxPages = options.maxPages ?? 2;
  const issues: PreExportIssue[] = [];
  const add = (issue: PreExportIssue) => issues.push(issue);

  // Contact
  const { contact } = profile;
  if (!contact.fullName.trim()) add({ id: "contact-name", severity: "blocker", area: "contact", message: "Add your name. Recruiters and parsers look for it at the top of the page." });
  if (!contact.email?.trim() && !contact.phone?.trim()) add({ id: "contact-method", severity: "blocker", area: "contact", message: "Add an email address or phone number so an employer can reach you." });
  if (contact.email?.trim() && !EMAIL_PATTERN.test(contact.email.trim())) add({ id: "contact-email-format", severity: "warning", area: "contact", message: "The email address does not look complete. Check it for typos." });
  if (contact.website?.trim() && !isUrl(contact.website.trim())) add({ id: "contact-website-format", severity: "warning", area: "contact", message: "The website should be a full address starting with https://." });
  contact.links.forEach((link, index) => {
    if (link.url.trim() && !isUrl(link.url.trim())) add({ id: `contact-link-${index}`, severity: "warning", area: "contact", message: `The “${link.label || "link"}” address should start with https://.` });
  });

  // Dates and role completeness
  for (const entry of profile.experience) {
    const label = entry.title.trim() || entry.employer.trim() || "An experience entry";
    if (!entry.title.trim() || !entry.employer.trim()) add({ id: `role-identity-${entry.id}`, severity: "warning", area: "sections", targetId: entry.id, message: `${label} is missing a role title or employer.` });
    if (!entry.bullets.some((b) => b.text.trim())) add({ id: `role-bullets-${entry.id}`, severity: "warning", area: "sections", targetId: entry.id, message: `${label} has no accomplishment bullets.` });
    const start = entry.startDate?.trim();
    const end = entry.current ? undefined : entry.endDate?.trim();
    if (!start) add({ id: `date-start-missing-${entry.id}`, severity: "warning", area: "dates", targetId: entry.id, message: `${label} has no start date.` });
    else if (toMonthIndex(start) === undefined) add({ id: `date-start-format-${entry.id}`, severity: "warning", area: "dates", targetId: entry.id, message: `${label}: use YYYY or YYYY-MM for the start date.` });
    if (!entry.current && !end) add({ id: `date-end-missing-${entry.id}`, severity: "warning", area: "dates", targetId: entry.id, message: `${label} has no end date. Enter one, or “Present” if you still work there.` });
    else if (end && !/^present$/i.test(end) && toMonthIndex(end) === undefined) add({ id: `date-end-format-${entry.id}`, severity: "warning", area: "dates", targetId: entry.id, message: `${label}: use YYYY, YYYY-MM, or Present for the end date.` });
    const startIndex = start ? toMonthIndex(start) : undefined;
    const endIndex = end ? toMonthIndex(end) : undefined;
    if (startIndex !== undefined && endIndex !== undefined && endIndex < startIndex) add({ id: `date-order-${entry.id}`, severity: "blocker", area: "dates", targetId: entry.id, message: `${label} ends before it starts. Check both dates.` });
    for (const bullet of entry.bullets) {
      if (bullet.text.length > LONG_BULLET_CHARS) add({ id: `bullet-long-${bullet.id}`, severity: "info", area: "length", targetId: bullet.id, message: `A bullet under ${label} is over ${LONG_BULLET_CHARS} characters; consider splitting it.` });
    }
  }
  const formats = new Set(profile.experience.flatMap((e) => [e.startDate, e.current ? undefined : e.endDate])
    .filter((d): d is string => Boolean(d && DATE_PATTERN.test(d))).map((d) => (d.includes("-") ? "month" : "year")));
  if (formats.size > 1) add({ id: "date-mixed-precision", severity: "info", area: "dates", message: "Some dates include a month and others only a year. Consistent precision reads more cleanly." });

  for (const entry of profile.education) {
    if (!entry.institution.trim()) add({ id: `education-institution-${entry.id}`, severity: "warning", area: "sections", targetId: entry.id, message: "An education entry is missing the institution name." });
  }

  // Empty sections in the chosen order (exporter skips nothing, so an empty heading would print)
  for (const key of order) {
    if (!sectionHasContent(profile, key)) add({ id: `section-empty-${key}`, severity: "info", area: "sections", message: `${SECTION_LABEL[key]} is empty. Remove it from the section order or add content.` });
  }

  // Provenance: generated text must trace to source facts (README data-model rule)
  const generated = [
    ...(profile.summary ? [profile.summary] : []),
    ...profile.experience.flatMap((e) => e.bullets),
    ...profile.customSections.flatMap((s) => s.items),
  ].filter((item) => item.sourceType === "generated" && item.sourceFactIds.length === 0);
  for (const item of generated) add({ id: `provenance-${item.id}`, severity: "blocker", area: "provenance", targetId: item.id, message: "A generated line has no linked source fact. Confirm it is accurate or rewrite it yourself." });

  const unconfirmed = [
    ...profile.skills, ...profile.certifications, ...profile.projects,
    ...(profile.summary ? [profile.summary] : []), ...profile.experience.flatMap((e) => e.bullets),
  ].filter((item) => item.sourceType === "import" && item.confidence !== "high");
  if (unconfirmed.length) add({ id: "provenance-unconfirmed-import", severity: "warning", area: "provenance", message: `${unconfirmed.length} imported item(s) have not been confirmed. Review them before sending this resume.` });

  // Fonts
  if (fonts.body < MIN_BODY_PT) add({ id: "font-body", severity: "warning", area: "fonts", message: `Body text is ${fonts.body}pt. Use at least ${MIN_BODY_PT}pt so it stays readable when printed or scanned.` });
  if (Math.min(fonts.contact, fonts.heading) < MIN_ANY_PT) add({ id: "font-small", severity: "warning", area: "fonts", message: `Some text is below ${MIN_ANY_PT}pt and may be hard to read.` });

  // Overflow estimate
  const lines = estimateLines(profile, order) * (fonts.body / 10);
  const estimatedPages = Math.max(1, Math.ceil(lines / LINES_PER_PAGE));
  if (estimatedPages > maxPages) add({ id: "length-pages", severity: "warning", area: "length", message: `This resume is estimated at about ${estimatedPages} pages. Consider trimming to ${maxPages} or fewer.` });
  if (profile.skills.length > 20) add({ id: "length-skills", severity: "info", area: "length", message: `${profile.skills.length} skills are listed one per line in the export. Keep the most relevant ones for this role.` });

  const rank: Record<CheckSeverity, number> = { blocker: 0, warning: 1, info: 2 };
  issues.sort((a, b) => rank[a.severity] - rank[b.severity]);
  return { issues, ready: !issues.some((issue) => issue.severity === "blocker"), estimatedPages };
}
