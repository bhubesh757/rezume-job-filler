// Owner: Claude (extension UI half). Import review queue.
// README §1.5–1.6: ask the user to resolve low-confidence or conflicting facts rather than
// silently choosing, and let them correct the profile before it becomes the source of truth.
import type { Confidence, ResumeProfile } from "@rezume/contracts";

export type ReviewKind = "skill" | "certification" | "project" | "summary" | "bullet" | "role" | "education";

export interface ReviewItem {
  id: string;
  kind: ReviewKind;
  /** Short user-facing label; contains the user's own text, render only locally. */
  label: string;
  reason: string;
  confidence: Confidence;
  /** Whether "Confirm" is meaningful (role/education gaps need an edit instead). */
  confirmable: boolean;
}

const needsReview = (item: { sourceType: string; confidence: Confidence }) =>
  item.sourceType === "import" && item.confidence !== "high";

const DATE_PATTERN = /^\d{4}(?:-(?:0[1-9]|1[0-2]))?$/;

export function buildReviewQueue(profile: ResumeProfile): ReviewItem[] {
  const items: ReviewItem[] = [];
  const unconfirmed = "Imported automatically. Confirm it matches your records.";
  if (profile.summary && needsReview(profile.summary)) items.push({ id: profile.summary.id, kind: "summary", label: profile.summary.text, reason: unconfirmed, confidence: profile.summary.confidence, confirmable: true });
  for (const skill of profile.skills) if (needsReview(skill)) items.push({ id: skill.id, kind: "skill", label: skill.name, reason: unconfirmed, confidence: skill.confidence, confirmable: true });
  for (const cert of profile.certifications) if (needsReview(cert)) items.push({ id: cert.id, kind: "certification", label: cert.name, reason: unconfirmed, confidence: cert.confidence, confirmable: true });
  for (const project of profile.projects) if (needsReview(project)) items.push({ id: project.id, kind: "project", label: project.name, reason: unconfirmed, confidence: project.confidence, confirmable: true });

  for (const role of profile.experience) {
    const name = [role.title, role.employer].filter((v) => v.trim()).join(" · ") || "Untitled role";
    const gaps = [!role.title.trim() && "role title", !role.employer.trim() && "employer", !role.startDate?.trim() && "start date"].filter(Boolean);
    if (gaps.length) items.push({ id: role.id, kind: "role", label: name, reason: `Missing ${gaps.join(", ")}. The importer could not tell these apart reliably.`, confidence: "low", confirmable: false });
    const start = role.startDate?.trim();
    const end = role.endDate?.trim();
    if (start && end && DATE_PATTERN.test(start) && DATE_PATTERN.test(end) && end.localeCompare(start) < 0) {
      items.push({ id: `${role.id}:dates`, kind: "role", label: name, reason: "The end date is earlier than the start date. Choose the correct dates.", confidence: "low", confirmable: false });
    }
    for (const bullet of role.bullets) if (needsReview(bullet)) items.push({ id: bullet.id, kind: "bullet", label: bullet.text, reason: unconfirmed, confidence: bullet.confidence, confirmable: true });
  }
  for (const edu of profile.education) {
    if (!edu.degree?.trim() && !edu.field?.trim()) items.push({ id: edu.id, kind: "education", label: edu.institution || "Untitled education", reason: "Degree and field were not detected. Split this line into institution, degree, and field.", confidence: "low", confirmable: false });
  }
  return items;
}

/** Marks facts as user-confirmed. Text is unchanged; only provenance metadata moves from import to user. */
export function confirmFacts(profile: ResumeProfile, ids: ReadonlySet<string>): ResumeProfile {
  const confirm = <T extends { id: string; sourceType: "user" | "import" | "generated"; confidence: Confidence; sourceLabel?: string }>(item: T): T =>
    ids.has(item.id) && item.sourceType === "import"
      ? { ...item, sourceType: "user", confidence: "high", sourceLabel: "Imported, confirmed by you" }
      : item;
  return {
    ...profile,
    updatedAt: new Date().toISOString(),
    summary: profile.summary && confirm(profile.summary),
    skills: profile.skills.map(confirm),
    certifications: profile.certifications.map(confirm),
    projects: profile.projects.map(confirm),
    experience: profile.experience.map((role) => ({ ...role, bullets: role.bullets.map(confirm) })),
  };
}

/** Removes facts the user says are wrong. Never removes roles or education (those need an edit, not a delete-by-review). */
export function discardFacts(profile: ResumeProfile, ids: ReadonlySet<string>): ResumeProfile {
  const keep = (item: { id: string }) => !ids.has(item.id);
  return {
    ...profile,
    updatedAt: new Date().toISOString(),
    summary: profile.summary && keep(profile.summary) ? profile.summary : undefined,
    skills: profile.skills.filter(keep),
    certifications: profile.certifications.filter(keep),
    projects: profile.projects.filter(keep),
    experience: profile.experience.map((role) => ({ ...role, bullets: role.bullets.filter(keep) })),
  };
}
