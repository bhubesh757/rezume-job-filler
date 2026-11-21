// Converts a ResumeProfile to the editor's plain form and back. Existing items keep their ids and provenance;
// anything the user typed is recorded as their own (sourceType "user"), never as generated.
import type { ResumeProfile } from "@rezume/contracts";

export interface ExperienceForm { id: string; title: string; employer: string; location: string; startDate: string; endDate: string; current: boolean; bullets: string }
export interface EducationForm { id: string; institution: string; degree: string; field: string; endDate: string }
export interface ProfileForm {
  fullName: string; email: string; phone: string; location: string; website: string;
  headline: string; summary: string; skills: string;
  experience: ExperienceForm[]; education: EducationForm[];
}

const newId = () => crypto.randomUUID();
const userFact = (id: string) => ({ id, sourceType: "user" as const, confidence: "high" as const });

export function toForm(p: ResumeProfile): ProfileForm {
  return {
    fullName: p.contact.fullName ?? "", email: p.contact.email ?? "", phone: p.contact.phone ?? "", location: p.contact.location ?? "", website: p.contact.website ?? "",
    headline: p.headline ?? "", summary: p.summary?.text ?? "", skills: p.skills.map((s) => s.name).join(", "),
    experience: p.experience.map((e) => ({ id: e.id, title: e.title, employer: e.employer, location: e.location ?? "", startDate: e.startDate ?? "", endDate: e.endDate ?? "", current: Boolean(e.current), bullets: e.bullets.map((b) => b.text).join("\n") })),
    education: p.education.map((e) => ({ id: e.id, institution: e.institution, degree: e.degree ?? "", field: e.field ?? "", endDate: e.endDate ?? "" })),
  };
}

const opt = (s: string) => (s.trim() ? s.trim() : undefined);

export function fromForm(f: ProfileForm, base: ResumeProfile): ResumeProfile {
  const oldSkills = new Map(base.skills.map((s) => [s.name.toLowerCase(), s]));
  const seen = new Set<string>();
  const skillNames = f.skills.split(",").map((s) => s.trim()).filter((s) => s && !seen.has(s.toLowerCase()) && seen.add(s.toLowerCase()));
  const summaryText = f.summary.trim();
  return {
    ...base,
    updatedAt: new Date().toISOString(),
    contact: { ...base.contact, fullName: f.fullName.trim(), email: opt(f.email), phone: opt(f.phone), location: opt(f.location), website: opt(f.website) },
    headline: opt(f.headline),
    summary: summaryText
      ? (base.summary && base.summary.text === summaryText ? base.summary : { ...userFact(base.summary?.id ?? newId()), text: summaryText, sourceFactIds: [] })
      : undefined,
    skills: skillNames.map((name) => oldSkills.get(name.toLowerCase()) ?? { ...userFact(newId()), name }),
    experience: f.experience.filter((e) => e.title.trim() || e.employer.trim()).map((e) => {
      const old = base.experience.find((x) => x.id === e.id);
      const lines = e.bullets.split("\n").map((l) => l.replace(/^\s*[•\-*]\s*/, "").trim()).filter(Boolean);
      return {
        id: e.id, title: e.title.trim(), employer: e.employer.trim(), location: opt(e.location), startDate: opt(e.startDate),
        endDate: e.current ? undefined : opt(e.endDate), current: e.current || undefined,
        bullets: lines.map((text, i) => {
          const same = old?.bullets.find((b) => b.text === text) ?? (old?.bullets[i] && old.bullets[i].text === text ? old.bullets[i] : undefined);
          return same ?? { ...userFact(newId()), text, sourceFactIds: [] };
        }),
      };
    }),
    education: f.education.filter((e) => e.institution.trim()).map((e) => {
      const old = base.education.find((x) => x.id === e.id);
      return { ...old, id: e.id, institution: e.institution.trim(), degree: opt(e.degree), field: opt(e.field), endDate: opt(e.endDate) };
    }),
  };
}

export const blankExperience = (): ExperienceForm => ({ id: newId(), title: "", employer: "", location: "", startDate: "", endDate: "", current: false, bullets: "" });
export const blankEducation = (): EducationForm => ({ id: newId(), institution: "", degree: "", field: "", endDate: "" });
