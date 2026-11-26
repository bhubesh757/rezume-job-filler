// Local, explainable skill fit between a profile and a job description. Nothing leaves the browser.
import type { ResumeProfile } from "@rezume/contracts";
import { canonicalSkill, findSkillEntry, mentionsSkill } from "@rezume/analysis/skills";
import type { JobSkills } from "../journey/contracts";

/** Skills and tools commonly named in job posts. Matching is whole-word and case-insensitive. */
const VOCABULARY = [
  "python", "go", "golang", "java", "javascript", "typescript", "c++", "c#", "rust", "ruby", "scala", "kotlin", "swift", "php", "sql", "bash",
  "react", "angular", "vue", "node.js", "next.js", "django", "flask", "fastapi", "spring", "graphql", "rest",
  "aws", "azure", "gcp", "google cloud", "kubernetes", "docker", "terraform", "ansible", "helm", "linux", "ci/cd", "jenkins", "github actions", "gitops", "argo cd",
  "prometheus", "grafana", "opentelemetry", "datadog", "splunk", "elk", "observability", "monitoring", "alerting", "incident response", "on-call", "sre", "slo",
  "postgresql", "mysql", "mongodb", "redis", "kafka", "spark", "airflow", "snowflake", "bigquery", "elasticsearch",
  "machine learning", "deep learning", "llm", "large language models", "generative ai", "genai", "nlp", "computer vision", "pytorch", "tensorflow", "rag", "vector databases", "langchain", "vllm", "mlops",
  "microservices", "distributed systems", "system design", "networking", "security", "testing", "agile", "scrum", "accessibility",
];

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const contains = (text: string, term: string) => new RegExp(`(^|[^a-z0-9+#])${escape(term)}($|[^a-z0-9+#])`, "i").test(text);

export interface JobFit {
  matched: string[];
  missing: string[];
  total: number;
  level: "strong" | "good" | "stretch" | "unknown";
}

function profileText(profile: ResumeProfile): string {
  return profileTextRaw(profile).toLowerCase();
}

/** Profile evidence with its original case (case-sensitive skill spellings such as "Go" or "R" need it). */
function profileTextRaw(profile: ResumeProfile): string {
  return [
    profile.headline, profile.summary?.text,
    ...profile.skills.map((s) => s.name),
    ...profile.experience.flatMap((e) => [e.title, ...e.bullets.map((b) => b.text)]),
    ...profile.projects.map((p) => `${p.name} ${p.details ?? ""}`),
    ...profile.certifications.map((c) => c.name),
  ].filter(Boolean).join(" \n ");
}

/**
 * Which skills the job asks for, and which of them your profile shows evidence of.
 * Without `skills` this is the v0.11 behaviour (small fixed vocabulary). With extracted `skills` (local or API, see
 * jobSkills.ts) those are the asked skills, and matching is synonym-aware: "k8s" in the profile counts for Kubernetes.
 */
export function jobFit(profile: ResumeProfile, description: string, skills?: JobSkills): JobFit {
  if (skills) return jobFitFromSkills(profile, description, skills);
  const job = description.toLowerCase();
  if (job.trim().length < 80) return { matched: [], missing: [], total: 0, level: "unknown" };
  const mine = profileText(profile);
  const asked = new Map<string, string>(); // lower -> display
  for (const term of VOCABULARY) if (contains(job, term)) asked.set(term, term);
  for (const skill of profile.skills) {
    const name = skill.name.trim();
    if (name.length >= 2 && contains(job, name.toLowerCase())) asked.set(name.toLowerCase(), name);
  }
  // Prefer the profile's own spelling for display.
  const display = (lower: string) => profile.skills.find((s) => s.name.toLowerCase() === lower)?.name ?? asked.get(lower) ?? lower;
  const matched: string[] = [];
  const missing: string[] = [];
  for (const lower of asked.keys()) (contains(mine, lower) ? matched : missing).push(display(lower));
  const total = matched.length + missing.length;
  const ratio = total ? matched.length / total : 0;
  return { matched, missing, total, level: total < 3 ? "unknown" : ratio >= 0.6 ? "strong" : ratio >= 0.35 ? "good" : "stretch" };
}

/** True when the profile text shows the skill under its name, any vocabulary alias, or one of `aliases`. */
export function profileHasSkill(profileEvidence: string, name: string, aliases: string[] = []): boolean {
  const entry = findSkillEntry(name);
  if (entry ? mentionsSkill(profileEvidence, entry.name) : mentionsSkill(profileEvidence, name)) return true;
  return aliases.some((alias) => alias.trim().length >= 2 && mentionsSkill(profileEvidence, alias));
}

function jobFitFromSkills(profile: ResumeProfile, description: string, extracted: JobSkills): JobFit {
  if ((description ?? "").trim().length < 80 && !extracted.skills.length) return { matched: [], missing: [], total: 0, level: "unknown" };
  const evidence = profileTextRaw(profile);
  const asked = new Map<string, { name: string; aliases: string[] }>(); // canonical lower -> skill
  for (const skill of extracted.skills) {
    const name = canonicalSkill(skill.name);
    if (name && !asked.has(name.toLowerCase())) asked.set(name.toLowerCase(), { name, aliases: skill.aliases ?? [] });
  }
  // Profile skills the posting names that the vocabulary does not know (e.g. an in-house tool).
  for (const skill of profile.skills) {
    const name = skill.name.trim();
    const key = canonicalSkill(name).toLowerCase();
    if (name.length >= 2 && !asked.has(key) && !findSkillEntry(name) && mentionsSkill(description ?? "", name)) asked.set(key, { name, aliases: [] });
  }
  // Prefer the profile's own spelling for display ("K8s" stays as the user wrote it when it is their skill name).
  const display = (key: string, fallback: string) => profile.skills.find((s) => canonicalSkill(s.name).toLowerCase() === key)?.name ?? fallback;
  const matched: string[] = [];
  const missing: string[] = [];
  for (const [key, skill] of asked) (profileHasSkill(evidence, skill.name, skill.aliases) ? matched : missing).push(display(key, skill.name));
  const total = matched.length + missing.length;
  const ratio = total ? matched.length / total : 0;
  return { matched, missing, total, level: total < 3 ? "unknown" : ratio >= 0.6 ? "strong" : ratio >= 0.35 ? "good" : "stretch" };
}

export const FIT_LABEL: Record<JobFit["level"], string> = {
  strong: "Strong fit", good: "Good fit", stretch: "A stretch", unknown: "Not enough detail",
};
