// Applies reviewed tailoring suggestions to a copy of a profile (server side, for the hosted web app).
// Same rules as the extension's applySuggestion: only the reviewed proposed text is placed where the
// suggestion points; a skills suggestion can only reorder skills already in the profile.
import type { ResumeProfile, TailoringSuggestion } from "@rezume/contracts";

export function applyTailoringSuggestion(profile: ResumeProfile, suggestion: TailoringSuggestion, newId: () => string = () => crypto.randomUUID()): ResumeProfile {
  const generated = (text: string) => ({
    id: newId(), text, sourceType: "generated" as const, sourceLabel: "User accepted source-linked suggestion",
    confidence: suggestion.confidence, sourceFactIds: [...suggestion.sourceFactIds],
  });
  if (suggestion.section === "skills") {
    const names = suggestion.proposedText.split(",").map((name) => name.trim().toLowerCase()).filter(Boolean);
    const ranks = new Map(names.map((name, index) => [name, index]));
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
