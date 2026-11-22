import type { TailoringRequest, TailoringResponse, TailoringSuggestion } from "@rezume/contracts";
import { collectSourceFacts, findUnsupportedClaims } from "@rezume/analysis";
import { createTailoringProvider } from "./provider.js";

function normalize(value: string): string {
  return value.toLocaleLowerCase().replace(/[^\p{L}\p{N}+#.]+/gu, " ").trim();
}

function verifyOriginalText(suggestion: TailoringSuggestion, sourceTexts: string[]): boolean {
  const originalTokens = normalize(suggestion.originalText).split(/\s+/).filter((token) => token.length > 1);
  const sourceTokens = new Set(sourceTexts.flatMap((text) => normalize(text).split(/\s+/)));
  return originalTokens.length > 0 && originalTokens.every((token) => sourceTokens.has(token));
}

// Claim types an AI rewrite must never introduce unless the cited source facts already state them.
const CLAIM_PATTERNS: Array<{ label: string; pattern: RegExp }> = [
  { label: "a degree", pattern: /\b(ph\.?\s?d|doctorate|doctoral|master'?s|bachelor'?s|mba|m\.?sc|b\.?sc|degree)\b/i },
  { label: "a certification or license", pattern: /\b(certified|certification|certificate|licensed|license)\b/i },
  { label: "people leadership", pattern: /\b(led|lead|leading|managed|manage|managing|supervised|mentored|directed|headed|oversaw)\b[^.;]{0,40}\b(team|teams|engineers|developers|people|staff|reports|members|group)\b/i },
  { label: "tenure or experience length", pattern: /\b(years?|yrs|decades?)\s+of\s+(experience|expertise)\b|\b(seasoned|veteran|expert in)\b/i },
  { label: "an award, patent, or publication", pattern: /\b(award|awarded|patent|patented|published|publication)\b/i },
];

const COMMON_WORDS = new Set(["the", "and", "for", "with", "from", "into", "that", "this", "using", "across", "within", "while", "through", "their", "they", "them", "our", "your", "you", "are", "was", "were", "has", "have", "had", "will", "can", "able", "such", "including", "experience", "work", "working", "role", "team", "skills", "strong", "ability", "new", "key", "high", "quality"]);
const stem = (token: string) => token.replace(/(ies|es|s)$/, "");

/** Content words the proposal takes from the job description that none of the cited facts contain (keyword stuffing). */
function jobTermsNotInSources(proposed: string, sourceTexts: string[], jobDescription: string): string[] {
  const words = (text: string) => normalize(text).split(/\s+/).filter((token) => token.length >= 3 && !COMMON_WORDS.has(token)).map(stem);
  const source = new Set(sourceTexts.flatMap(words));
  const job = new Set(words(jobDescription));
  return [...new Set(words(proposed).filter((token) => job.has(token) && !source.has(token)))];
}

function validateSuggestion(suggestion: TailoringSuggestion, validSources: Map<string, string>, jobDescription: string): TailoringSuggestion {
  const issues: string[] = [];
  const sourceTexts = suggestion.sourceFactIds.map((sourceId) => validSources.get(sourceId)).filter((value): value is string => Boolean(value));
  if (!suggestion.sourceFactIds.length) issues.push("The suggestion has no source fact references.");
  if (sourceTexts.length !== suggestion.sourceFactIds.length) issues.push("The suggestion refers to a source fact that is not in the submitted profile.");
  if (!verifyOriginalText(suggestion, sourceTexts)) issues.push("The original text is not traceable to the selected source facts.");
  issues.push(...findUnsupportedClaims(suggestion.proposedText, sourceTexts));
  for (const { label, pattern } of CLAIM_PATTERNS) {
    if (pattern.test(suggestion.proposedText) && !sourceTexts.some((text) => pattern.test(text))) {
      issues.push(`The proposed text claims ${label}, which the selected source facts do not state.`);
    }
  }
  const stuffed = jobTermsNotInSources(suggestion.proposedText, sourceTexts, jobDescription);
  if (stuffed.length) issues.push(`The proposed text adds job-description term(s) not found in your source facts: ${stuffed.slice(0, 6).join(", ")}.`);
  if (suggestion.section === "skills") {
    // A skills suggestion may only reorder or regroup skills already in the source facts.
    const allowed = new Set(sourceTexts.flatMap((text) => normalize(text).split(/\s+/)));
    const added = normalize(suggestion.proposedText).split(/\s+/).filter((token) => token.length > 1 && !allowed.has(token));
    if (added.length) issues.push("The skills suggestion adds term(s) that are not in the selected source facts.");
  }
  if (suggestion.matchedRequirements.some((phrase) => !jobDescription.toLocaleLowerCase().includes(phrase.toLocaleLowerCase()))) {
    issues.push("One or more matched requirements are absent from the supplied job description.");
  }
  if (!suggestion.proposedText.trim()) issues.push("The proposed text is empty.");
  return {
    ...suggestion,
    status: issues.length ? "blocked" : "needs_review",
    validationIssues: [...new Set(issues)],
  };
}

/**
 * Re-applies these rules to suggestions produced elsewhere (the Python AI service). Checks only add issues: a
 * suggestion the other service blocked stays blocked, with both sets of issues.
 */
export function revalidateSuggestions(request: TailoringRequest, suggestions: TailoringSuggestion[]): TailoringSuggestion[] {
  const sources = collectSourceFacts(request.profile);
  return suggestions.map((raw) => {
    const suggestion: TailoringSuggestion = {
      ...raw,
      originalText: String(raw.originalText ?? ""),
      proposedText: String(raw.proposedText ?? ""),
      sourceFactIds: Array.isArray(raw.sourceFactIds) ? raw.sourceFactIds.map(String) : [],
      matchedRequirements: Array.isArray(raw.matchedRequirements) ? raw.matchedRequirements.map(String) : [],
      validationIssues: Array.isArray(raw.validationIssues) ? raw.validationIssues.map(String) : [],
    };
    const checked = validateSuggestion(suggestion, sources, request.jobDescription);
    const issues = [...new Set([...suggestion.validationIssues, ...checked.validationIssues])];
    return { ...checked, status: raw.status === "blocked" || issues.length ? "blocked" : "needs_review", validationIssues: issues };
  });
}

export async function tailorResume(request: TailoringRequest): Promise<TailoringResponse> {
  const provider = createTailoringProvider();
  const generated = await provider.generate(request);
  const sources = collectSourceFacts(request.profile);
  const suggestions = generated.slice(0, 30).map((suggestion) => validateSuggestion(suggestion, sources, request.jobDescription));
  const hasBlocked = suggestions.some((suggestion) => suggestion.status === "blocked");
  return {
    requestId: crypto.randomUUID(),
    suggestions,
    limitations: [
      provider.name === "mock"
        ? "Mock mode uses local phrase matching and only reorders existing skills. Configure AI_PROVIDER (gemini or openai) and a server-side key for AI-generated rewrite suggestions."
        : "AI output is untrusted until deterministic source checks and your review. This validator cannot prove that every semantic claim is true.",
      "Suggestions remain drafts. Review each diff before accepting; no source text is changed automatically.",
      ...(hasBlocked ? ["One or more suggestions failed provenance checks and must not be accepted as-is."] : []),
      ...(suggestions.length === 0 ? ["No supported tailoring suggestion was found for the supplied profile and job description."] : []),
    ],
  };
}
