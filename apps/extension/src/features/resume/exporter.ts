import { Document, HeadingLevel, Packer, Paragraph, TextRun } from "docx";
import { jsPDF } from "jspdf";
import type { ResumeProfile } from "@rezume/contracts";
import { encodeBlob, MIME_BY_EXT, safeFileName } from "../library/files";
import type { StoredResumeFile } from "../library/types";

export type ResumeTemplate = "clear" | "editorial" | "compact";

export type ResumeSectionKey = "summary" | "experience" | "education" | "skills" | "projects" | "certifications";
export const DEFAULT_SECTION_ORDER: ResumeSectionKey[] = ["summary", "experience", "education", "skills", "projects", "certifications"];

function sections(profile: ResumeProfile, order: ResumeSectionKey[] = DEFAULT_SECTION_ORDER) {
  const byKey: Record<ResumeSectionKey, { title: string; lines: string[] }> = {
    summary: { title: "Profile", lines: [profile.headline, profile.summary?.text].filter(Boolean) as string[] },
    experience: { title: "Experience", lines: profile.experience.flatMap((entry) => [
      [entry.title, entry.employer].filter(Boolean).join(" · ") + (entry.startDate ? `  |  ${entry.startDate} – ${entry.current ? "Present" : entry.endDate ?? ""}` : ""),
      ...entry.bullets.map((bullet) => `• ${bullet.text}`),
    ].filter((line) => line.trim() !== "")) },
    education: { title: "Education", lines: profile.education.map((entry) => [entry.degree, entry.field, entry.institution, entry.endDate].filter(Boolean).join(" · ")) },
    skills: { title: "Skills", lines: profile.skills.map((skill) => skill.name) },
    projects: { title: "Projects", lines: profile.projects.map((project) => `${project.name}${project.details ? ` — ${project.details}` : ""}`) },
    certifications: { title: "Certifications", lines: profile.certifications.map((item) => `${item.name}${item.issuer ? ` · ${item.issuer}` : ""}`) },
  };
  return order.map((key) => byKey[key]);
}

async function docxBlob(profile: ResumeProfile, template: ResumeTemplate, order: ResumeSectionKey[]): Promise<Blob> {
  const body = [
    new Paragraph({ text: profile.contact.fullName || "Resume", heading: HeadingLevel.TITLE }),
    new Paragraph({ text: [profile.contact.email, profile.contact.phone, profile.contact.location, profile.contact.website].filter(Boolean).join(" · ") }),
    ...sections(profile, order).flatMap((section) => [
      new Paragraph({ text: section.title, heading: HeadingLevel.HEADING_1 }),
      ...section.lines.map((line) => new Paragraph({ children: [new TextRun(line)], spacing: { after: template === "compact" ? 70 : 130 } })),
    ]),
  ];
  const doc = new Document({ sections: [{ properties: {}, children: body }] });
  return Packer.toBlob(doc);
}

export async function exportDocx(profile: ResumeProfile, template: ResumeTemplate, order = DEFAULT_SECTION_ORDER): Promise<void> {
  download(await docxBlob(profile, template, order), `${slug(profile.contact.fullName || "resume")}.docx`);
}

/** Builds the DOCX and returns it as stored bytes (for the résumé library) instead of downloading it. */
export async function buildDocxFile(profile: ResumeProfile, template: ResumeTemplate = "clear", order = DEFAULT_SECTION_ORDER, name?: string): Promise<StoredResumeFile> {
  const fileName = safeFileName(name || profile.contact.fullName || "resume", "docx");
  return encodeBlob(await docxBlob(profile, template, order), fileName, MIME_BY_EXT.docx);
}

function buildPdf(profile: ResumeProfile, template: ResumeTemplate, order: ResumeSectionKey[]): jsPDF {
  const pdf = new jsPDF({ unit: "pt", format: "letter" });
  const margin = 48;
  const width = 612 - margin * 2;
  let y = 52;
  const compact = template === "compact";
  const add = (text: string, size: number, bold = false, color = "#17211e") => {
    pdf.setFont("helvetica", bold ? "bold" : "normal");
    pdf.setFontSize(size);
    pdf.setTextColor(color);
    const chunks = pdf.splitTextToSize(text, width) as string[];
    for (const chunk of chunks) {
      if (y > 740) { pdf.addPage(); y = 52; }
      pdf.text(chunk, margin, y);
      y += size * (compact ? 1.2 : 1.45);
    }
  };
  add(profile.contact.fullName || "Resume", template === "editorial" ? 28 : 24, true, template === "editorial" ? "#245d52" : "#17211e");
  add([profile.contact.email, profile.contact.phone, profile.contact.location, profile.contact.website].filter(Boolean).join("  ·  "), 9, false, "#59645f");
  y += 12;
  for (const section of sections(profile, order)) {
    if (!section.lines.length) continue;
    add(section.title.toUpperCase(), 10, true, "#245d52");
    y += 3;
    section.lines.forEach((line) => add(line, 10, false));
    y += compact ? 5 : 10;
  }
  return pdf;
}

export function exportPdf(profile: ResumeProfile, template: ResumeTemplate, order = DEFAULT_SECTION_ORDER): void {
  buildPdf(profile, template, order).save(`${slug(profile.contact.fullName || "resume")}.pdf`);
}

/** Builds the PDF and returns it as stored bytes (for the résumé library) instead of downloading it. */
export async function buildPdfFile(profile: ResumeProfile, template: ResumeTemplate = "clear", order = DEFAULT_SECTION_ORDER, name?: string): Promise<StoredResumeFile> {
  const fileName = safeFileName(name || profile.contact.fullName || "resume", "pdf");
  const bytes = buildPdf(profile, template, order).output("arraybuffer");
  return encodeBlob(new Blob([bytes], { type: MIME_BY_EXT.pdf }), fileName, MIME_BY_EXT.pdf);
}

function slug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "resume";
}

function download(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
