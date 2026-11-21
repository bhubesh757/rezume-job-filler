// Local, explainable skill fit between a profile and a job description. Nothing leaves the browser.
import type { ResumeProfile } from "@rezume/contracts";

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
  return [
    profile.headline, profile.summary?.text,
    ...profile.skills.map((s) => s.name),
    ...profile.experience.flatMap((e) => [e.title, ...e.bullets.map((b) => b.text)]),
    ...profile.projects.map((p) => `${p.name} ${p.details ?? ""}`),
    ...profile.certifications.map((c) => c.name),
  ].filter(Boolean).join(" \n ").toLowerCase();
}

/** Which skills the job asks for, and which of them your profile shows evidence of. */
export function jobFit(profile: ResumeProfile, description: string): JobFit {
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

export const FIT_LABEL: Record<JobFit["level"], string> = {
  strong: "Strong fit", good: "Good fit", stretch: "A stretch", unknown: "Not enough detail",
};
