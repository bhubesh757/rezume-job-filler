import type { AtsComponent, AtsReport, Confidence, ResumeProfile } from "@rezume/contracts";

const WEIGHTS = {
  parseability: 25,
  roleAlignment: 30,
  evidenceStrength: 20,
  completeness: 15,
  consistencyReadability: 10,
} as const;

const SYNONYMS: Record<string, string[]> = {
  javascript: ["js", "ecmascript"],
  typescript: ["ts"],
  "machine learning": ["ml"],
  "artificial intelligence": ["ai"],
  "rest api": ["restful api", "rest apis"],
  "large language models": ["llm", "llms"],
  "project management": ["program management"],
};

const normalize = (value: string) => value.toLocaleLowerCase().replace(/[^\p{L}\p{N}+#.]+/gu, " ").trim();

function allResumeText(profile: ResumeProfile): string {
  const parts = [profile.headline, profile.summary?.text, ...profile.skills.map((item) => item.name)];
  for (const role of profile.experience) {
    parts.push(role.title, role.employer, role.location, role.startDate, role.endDate);
    parts.push(...role.bullets.map((bullet) => bullet.text));
  }
  for (const item of profile.education) parts.push(item.institution, item.degree, item.field, item.details);
  parts.push(...profile.certifications.map((item) => item.name));
  parts.push(...profile.projects.flatMap((item) => [item.name, item.details]));
  parts.push(...profile.customSections.flatMap((section) => [section.title, ...section.items.map((item) => item.text)]));
  return parts.filter(Boolean).join("\n");
}

function extractRequirements(jobDescription: string): string[] {
  const lines = jobDescription.split(/[\n•;]+/).map((line) => line.trim()).filter(Boolean);
  const fromRequirementLines = lines
    .filter((line) => /\b(required|must|minimum|proficient|experience with|knowledge of|skills in|qualification|responsibilit)/i.test(line))
    .flatMap((line) => {
      const cleaned = line.replace(/^(?:[-*]|\d+[.)])\s*/, "").replace(/^(?:required|preferred|must have)\s*:?[\s]*/i, "");
      return cleaned.length <= 90 ? [cleaned] : cleaned.split(/,|\band\b|\bor\b/i).map((part) => part.trim());
    });

  const vocabulary = [
    "JavaScript", "TypeScript", "Python", "Java", "C++", "C#", "SQL", "React", "Node.js", "Fastify", "AWS", "Azure", "GCP", "Docker", "Kubernetes", "Git", "REST APIs", "GraphQL", "HTML", "CSS", "Machine Learning", "Artificial Intelligence", "Generative AI", "Large Language Models", "Prompt Engineering", "Data Analysis", "Project Management", "Communication", "Leadership", "Testing", "CI/CD", "PostgreSQL", "MongoDB", "Figma", "Excel", "Power BI", "Tableau",
  ];
  const fromVocabulary = vocabulary.filter((item) => new RegExp(`\\b${item.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(jobDescription));
  return [...new Set([...fromRequirementLines, ...fromVocabulary].map((item) => item.replace(/[.!?]$/, "").trim()).filter((item) => item.length > 1 && item.length < 100))].slice(0, 40);
}

function findEvidence(requirement: string, resume: string): { evidence: string[]; matchType?: "exact" | "synonym" } {
  const normalizedResume = normalize(resume);
  const normalizedRequirement = normalize(requirement);
  if (normalizedRequirement && normalizedResume.includes(normalizedRequirement)) {
    return { evidence: [`Resume text contains “${requirement}”.`], matchType: "exact" };
  }
  const alias = Object.entries(SYNONYMS).find(([term, values]) => term === normalizedRequirement || values.includes(normalizedRequirement));
  if (alias && [alias[0], ...alias[1]].some((item) => normalizedResume.includes(normalize(item)))) {
    return { evidence: [`Resume uses a recognized synonym for “${requirement}”.`], matchType: "synonym" };
  }
  return { evidence: [] };
}

function scoreComponent(
  id: AtsComponent["id"],
  label: string,
  score: number,
  explanation: string,
  evidence: string[],
  fixes: string[],
  confidence: Confidence,
): AtsComponent {
  return { id, label, score: Math.max(0, Math.min(WEIGHTS[id], Math.round(score))), maxScore: WEIGHTS[id], confidence, explanation, evidence, fixes };
}

export function scoreResume(profile: ResumeProfile, jobDescription: string): AtsReport {
  const resumeText = allResumeText(profile);
  const normalizedText = normalize(resumeText);
  const requirements = jobDescription.trim() ? extractRequirements(jobDescription) : [];
  const matchedRequirements: AtsReport["matchedRequirements"] = [];
  const missingRequirements: string[] = [];

  for (const phrase of requirements) {
    const match = findEvidence(phrase, resumeText);
    if (match.matchType) matchedRequirements.push({ phrase, evidence: match.evidence, matchType: match.matchType });
    else missingRequirements.push(phrase);
  }

  const parseChecks: string[] = [];
  if (profile.contact.fullName.trim()) parseChecks.push("Name is present.");
  if (profile.contact.email || profile.contact.phone) parseChecks.push("At least one contact method is present.");
  if (profile.experience.length) parseChecks.push(`${profile.experience.length} experience section(s) are structured as entries.`);
  if (profile.education.length) parseChecks.push(`${profile.education.length} education entry/entries are structured.`);
  const sectionHeads = [profile.summary && "summary", profile.experience.length && "experience", profile.education.length && "education", profile.skills.length && "skills"].filter(Boolean);
  const parseability = Math.min(WEIGHTS.parseability, (profile.contact.fullName ? 5 : 0) + (profile.contact.email || profile.contact.phone ? 5 : 0) + (sectionHeads.length >= 3 ? 7 : sectionHeads.length * 2) + (profile.experience.every((entry) => entry.bullets.length > 0) ? 5 : 0) + (resumeText.length > 250 ? 3 : 0));

  const roleScore = requirements.length ? (matchedRequirements.length / requirements.length) * WEIGHTS.roleAlignment : WEIGHTS.roleAlignment * 0.5;
  const exactCount = matchedRequirements.filter((item) => item.matchType === "exact").length;
  const roleEvidence = requirements.length
    ? [`${matchedRequirements.length} of ${requirements.length} extracted requirement phrases have resume evidence.`, `${exactCount} exact phrase matches; ${matchedRequirements.length - exactCount} synonym matches.`]
    : ["No job description was supplied; role alignment is a neutral estimate."];
  const roleFixes = missingRequirements.slice(0, 5).map((item) => `Review whether “${item}” is supported by your experience. Add it only if accurate.`);

  const bullets = profile.experience.flatMap((entry) => entry.bullets.map((bullet) => bullet.text)).filter(Boolean);
  const actionBullets = bullets.filter((bullet) => /\b(built|created|led|improved|reduced|increased|delivered|designed|launched|managed|implemented|analyzed|automated|developed|owned|mentored|optimized)\b/i.test(bullet));
  const measurableBullets = bullets.filter((bullet) => /\b\d+(?:\.\d+)?%?\b|\$\s?\d|\b(?:million|thousand|users|customers|hours|days|weeks)\b/i.test(bullet));
  const evidenceScore = bullets.length ? Math.min(WEIGHTS.evidenceStrength, Math.round((actionBullets.length / bullets.length) * 12 + (measurableBullets.length / bullets.length) * 8)) : 0;
  const evidenceNotes = [`${actionBullets.length} of ${bullets.length} bullets use a concrete action verb.`, `${measurableBullets.length} of ${bullets.length} bullets contain a measurable scope or outcome.`];

  const completionFields = [profile.contact.fullName, profile.contact.email || profile.contact.phone, profile.experience.length, profile.education.length, profile.skills.length, profile.contact.links.length].filter(Boolean).length;
  const completeness = Math.round((completionFields / 6) * WEIGHTS.completeness);
  const completenessNotes = [`${completionFields} of 6 core profile areas are populated.`];

  const dates = profile.experience.flatMap((entry) => [entry.startDate, entry.endDate]).filter((date): date is string => Boolean(date));
  const badDate = dates.some((date) => !/^\d{4}(?:-(?:0[1-9]|1[0-2]))?$/.test(date) && !/^present$/i.test(date));
  const repeatedBullets = new Set(bullets.map(normalize)).size < bullets.length;
  const readabilityScore = Math.max(0, WEIGHTS.consistencyReadability - (badDate ? 4 : 0) - (repeatedBullets ? 3 : 0) - (bullets.some((bullet) => bullet.length > 450) ? 2 : 0));
  const consistencyEvidence = [badDate ? "One or more dates do not use YYYY or YYYY-MM format." : "Experience dates use a consistent, parseable format.", repeatedBullets ? "Repeated experience bullets were detected." : "No duplicate experience bullets were detected."];
  const consistencyFixes = [badDate && "Review dates and use YYYY or YYYY-MM consistently.", repeatedBullets && "Review repeated bullets and keep the version with the clearest evidence."].filter((item): item is string => Boolean(item));

  const completeProfile = completionFields >= 4 && resumeText.length > 250;
  const confidence: Confidence = !completeProfile ? "low" : requirements.length >= 3 && bullets.length >= 2 ? "high" : "medium";
  const components: AtsComponent[] = [
    scoreComponent("parseability", "Parseability", parseability, "Estimates whether common resume sections and contact details can be recognized from the structured profile.", parseChecks, [!profile.experience.length && "Add structured work experience if applicable.", !profile.education.length && "Add education if applicable.", !profile.contact.email && !profile.contact.phone && "Add at least one contact method."].filter((item): item is string => Boolean(item)), confidence),
    scoreComponent("roleAlignment", "Role alignment", roleScore, "Compares extracted job-description phrases with resume text using exact phrase matches and a small documented synonym map. It does not model an employer's ATS.", roleEvidence, roleFixes, requirements.length ? confidence : "low"),
    scoreComponent("evidenceStrength", "Evidence strength", evidenceScore, "Looks for action-oriented bullets and measurable context already stated in the resume. It never recommends inventing metrics.", evidenceNotes, bullets.length && !measurableBullets.length ? ["If you have verified scope or outcomes, consider adding them in your own words."] : [], bullets.length ? confidence : "low"),
    scoreComponent("completeness", "Profile completeness", completeness, "Counts core profile areas present; relevance depends on the role and career stage.", completenessNotes, ["Review whether contact, experience, education, skills, and professional links are complete for your situation."], confidence),
    scoreComponent("consistencyReadability", "Consistency and readability", readabilityScore, "Checks date format consistency, duplicate bullets, and unusually long bullets in the structured data.", consistencyEvidence, consistencyFixes, confidence),
  ];
  const total = components.reduce((sum, component) => sum + component.score, 0);
  return {
    ...(confidence === "low" ? {} : { overallScore: total }),
    confidence,
    components,
    matchedRequirements,
    missingRequirements,
    caveats: [
      "This is an assistive heuristic, not a score from an employer or a guarantee of ATS success.",
      "Role-alignment coverage is limited to deterministic phrase and synonym matching; semantic similarity is not enabled.",
      ...(requirements.length === 0 ? ["Add a job description to calculate role-specific alignment."] : []),
      ...(confidence === "low" ? ["The profile is too sparse for a reliable headline score; component signals are shown without an overall score."] : []),
    ],
  };
}

export function collectSourceFacts(profile: ResumeProfile): Map<string, string> {
  const facts = new Map<string, string>();
  if (profile.summary) {
    facts.set(profile.summary.id, profile.summary.text);
    for (const sourceId of profile.summary.sourceFactIds) facts.set(sourceId, profile.summary.text);
  }
  for (const skill of profile.skills) facts.set(skill.id, skill.name);
  for (const role of profile.experience) {
    facts.set(role.id, [role.title, role.employer, role.location, role.startDate, role.endDate].filter(Boolean).join(" "));
    for (const bullet of role.bullets) {
      facts.set(bullet.id, bullet.text);
      for (const sourceId of bullet.sourceFactIds) facts.set(sourceId, bullet.text);
    }
  }
  for (const item of profile.education) facts.set(item.id, [item.degree, item.field, item.institution, item.details].filter(Boolean).join(" "));
  for (const item of profile.certifications) facts.set(item.id, [item.name, item.issuer, item.date].filter(Boolean).join(" "));
  for (const item of profile.projects) facts.set(item.id, [item.name, item.details].filter(Boolean).join(" "));
  for (const section of profile.customSections) {
    facts.set(section.id, section.title);
    for (const item of section.items) {
      facts.set(item.id, item.text);
      for (const sourceId of item.sourceFactIds) facts.set(sourceId, item.text);
    }
  }
  return facts;
}

export function findUnsupportedClaims(proposedText: string, sourceTexts: string[]): string[] {
  const issues: string[] = [];
  const source = sourceTexts.join("\n");
  const numericTokens = (value: string) => value.match(/\b\d[\d,.]*(?:%|x|k|m|bn)?\b|\b(?:19|20)\d{2}(?:[-/]\d{1,2})?\b/gi) ?? [];
  const unsupportedNumbers = numericTokens(proposedText).filter((token) => !numericTokens(source).some((sourceToken) => sourceToken.toLowerCase() === token.toLowerCase()));
  if (unsupportedNumbers.length) issues.push(`Proposed text adds number/date token(s) absent from the selected source facts: ${[...new Set(unsupportedNumbers)].join(", ")}.`);

  const properNames = proposedText.match(/\b(?:[A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,3}|[A-Z]{2,}(?:\s+[A-Z]{2,})*)\b/g) ?? [];
  const unsupportedNames = [...new Set(properNames.filter((name) => {
    if (/^(I|Led|Built|Created|Designed|Developed|Implemented|Improved|Managed|Analyzed|Worked|Used|Delivered|Responsible|Experience|Education|Skills|Summary|Project|Projects|Team|With|The|This|That|For|From|And|Or|Using|Across|Within|By|As|In|On|At|To|A|An)$/.test(name)) return false;
    return !source.toLocaleLowerCase().includes(name.toLocaleLowerCase());
  }))];
  if (unsupportedNames.length) issues.push(`Proposed text contains proper-name-like term(s) absent from the source facts: ${unsupportedNames.join(", ")}.`);
  return issues;
}
export { applyTailoringSuggestion } from "./apply.js";
