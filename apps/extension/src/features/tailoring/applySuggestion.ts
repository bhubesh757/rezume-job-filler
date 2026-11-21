// Pure helpers for applying reviewed tailoring suggestions to a copy of a profile.
// They never invent content: only the (user-reviewed) proposed text is placed where the suggestion targets.
import type { ResumeProfile, TailoringSuggestion } from "@rezume/contracts";

function newId(): string {
  return typeof crypto !== "undefined" && typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `g-${Math.random().toString(36).slice(2)}`;
}

/** Returns a new profile with the suggestion applied. The input profile is not changed. */
export function applySuggestion(profile: ResumeProfile, suggestion: TailoringSuggestion, evidence?: string): ResumeProfile {
  const sourceLabel = evidence?.trim() ? `User-supplied evidence: ${evidence.trim()}` : "User accepted source-linked suggestion";
  const generated = (text: string) => ({
    id: newId(), text, sourceType: "generated" as const, sourceLabel,
    confidence: suggestion.confidence, sourceFactIds: [...suggestion.sourceFactIds],
  });
  if (suggestion.section === "skills") {
    const names = suggestion.proposedText.split(",").map((name) => name.trim().toLowerCase()).filter(Boolean);
    const ranks = new Map(names.map((name, index) => [name, index]));
    // Reorders existing skills only; names that are not already in the profile are ignored.
    const skills = profile.skills
      .map((skill, index) => ({ skill, rank: ranks.get(skill.name.toLowerCase()) ?? names.length + index }))
      .sort((a, b) => a.rank - b.rank).map(({ skill }) => skill);
    return { ...profile, skills };
  }
  if (suggestion.section === "summary") return { ...profile, summary: generated(suggestion.proposedText) };
  if (suggestion.section === "headline") return { ...profile, headline: suggestion.proposedText };
  return {
    ...profile,
    experience: profile.experience.map((exp) => {
      const containsSource = exp.bullets.some((bullet) => suggestion.sourceFactIds.includes(bullet.id));
      if (exp.id !== suggestion.targetId && !containsSource) return exp;
      return {
        ...exp,
        bullets: exp.bullets.map((bullet) =>
          (suggestion.sourceFactIds.includes(bullet.id) || bullet.id === suggestion.targetId) && bullet.text === suggestion.originalText
            ? { ...generated(suggestion.proposedText), id: bullet.id }
            : bullet),
      };
    }),
  };
}

/** True when a suggestion may not be accepted without the user adding evidence. */
export function needsEvidence(suggestion: TailoringSuggestion): boolean {
  if (suggestion.validationIssues.length > 0 || suggestion.status === "blocked") return true;
  // A skills suggestion only reorders skills already in the profile, so it cannot add a claim.
  return suggestion.section !== "skills" && suggestion.sourceFactIds.length === 0;
}

/** Accepted statements that still lack support (no cited facts / failed validation, and no user evidence). */
export function unsupportedClaims(suggestions: TailoringSuggestion[], evidence: Record<string, string>): string[] {
  return suggestions
    .filter((item) => item.status === "accepted" && needsEvidence(item) && !evidence[item.id]?.trim())
    .map((item) => item.proposedText);
}

/** Looks up the text of a cited source fact so reviewers can compare it with the proposal. */
export function factText(profile: ResumeProfile, id: string): string | undefined {
  if (profile.summary?.id === id) return profile.summary.text;
  for (const exp of profile.experience) {
    if (exp.id === id) return [exp.title, exp.employer].filter(Boolean).join(" · ");
    const bullet = exp.bullets.find((item) => item.id === id);
    if (bullet) return bullet.text;
  }
  const simple = [...profile.skills, ...profile.projects, ...profile.certifications].find((item) => item.id === id);
  if (simple) return simple.name;
  const edu = profile.education.find((item) => item.id === id);
  if (edu) return [edu.degree, edu.field, edu.institution].filter(Boolean).join(" · ");
  return undefined;
}

/** Plain-text rendering of a profile, used for the whole-document before/after comparison. */
export function profileToText(profile: ResumeProfile): string {
  const lines: string[] = [profile.contact.fullName];
  if (profile.headline) lines.push(profile.headline);
  if (profile.summary?.text) lines.push("", "PROFILE", profile.summary.text);
  if (profile.experience.length) {
    lines.push("", "EXPERIENCE");
    for (const exp of profile.experience) {
      lines.push([exp.title, exp.employer].filter(Boolean).join(" · ") + (exp.startDate ? ` | ${exp.startDate} – ${exp.current ? "Present" : exp.endDate ?? ""}` : ""));
      for (const bullet of exp.bullets) lines.push(`• ${bullet.text}`);
    }
  }
  if (profile.education.length) lines.push("", "EDUCATION", ...profile.education.map((e) => [e.degree, e.field, e.institution, e.endDate].filter(Boolean).join(" · ")));
  if (profile.skills.length) lines.push("", "SKILLS", profile.skills.map((s) => s.name).join(", "));
  if (profile.projects.length) lines.push("", "PROJECTS", ...profile.projects.map((p) => `${p.name}${p.details ? ` — ${p.details}` : ""}`));
  if (profile.certifications.length) lines.push("", "CERTIFICATIONS", ...profile.certifications.map((c) => `${c.name}${c.issuer ? ` · ${c.issuer}` : ""}`));
  return lines.join("\n");
}
