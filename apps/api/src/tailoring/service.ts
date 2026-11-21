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

function validateSuggestion(suggestion: TailoringSuggestion, validSources: Map<string, string>, jobDescription: string): TailoringSuggestion {
  const issues: string[] = [];
  const sourceTexts = suggestion.sourceFactIds.map((sourceId) => validSources.get(sourceId)).filter((value): value is string => Boolean(value));
  if (!suggestion.sourceFactIds.length) issues.push("The suggestion has no source fact references.");
  if (sourceTexts.length !== suggestion.sourceFactIds.length) issues.push("The suggestion refers to a source fact that is not in the submitted profile.");
  if (!verifyOriginalText(suggestion, sourceTexts)) issues.push("The original text is not traceable to the selected source facts.");
  issues.push(...findUnsupportedClaims(suggestion.proposedText, sourceTexts));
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
        ? "Mock mode uses local phrase matching and only reorders existing skills. Configure AI_PROVIDER=openai and a server-side key for AI-generated rewrite suggestions."
        : "AI output is untrusted until deterministic source checks and your review. This validator cannot prove that every semantic claim is true.",
      "Suggestions remain drafts. Review each diff before accepting; no source text is changed automatically.",
      ...(hasBlocked ? ["One or more suggestions failed provenance checks and must not be accepted as-is."] : []),
      ...(suggestions.length === 0 ? ["No supported tailoring suggestion was found for the supplied profile and job description."] : []),
    ],
  };
}
