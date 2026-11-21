import type { TailoringRequest, TailoringSuggestion } from "@rezume/contracts";
import { OpenAiTailoringProvider } from "./providers/openai.js";
import { DEFAULT_GEMINI_MODEL, GeminiTailoringProvider } from "./providers/gemini.js";

export interface TailoringProvider {
  readonly name: string;
  generate(request: TailoringRequest): Promise<TailoringSuggestion[]>;
}

export class MockTailoringProvider implements TailoringProvider {
  readonly name = "mock";

  async generate(request: TailoringRequest): Promise<TailoringSuggestion[]> {
    const allSkills = request.profile.skills;
    const jobText = request.jobDescription.toLocaleLowerCase();
    const matches = allSkills.filter((skill) => jobText.includes(skill.name.toLocaleLowerCase()));
    const unmatched = allSkills.filter((skill) => !matches.includes(skill));
    if (!matches.length || matches.length === allSkills.length) return [];
    const ordered = [...matches, ...unmatched];
    const originalText = allSkills.map((skill) => skill.name).join(", ");
    const proposedText = ordered.map((skill) => skill.name).join(", ");
    if (originalText === proposedText) return [];
    return [{
      id: `mock-${request.profile.id}-skills`,
      section: "skills",
      originalText,
      proposedText,
      sourceFactIds: ordered.map((skill) => skill.id),
      matchedRequirements: matches.map((skill) => skill.name),
      rationale: "Local mock provider only reordered existing skills that occur in the supplied job description. It did not generate new resume facts.",
      confidence: "medium",
      status: "needs_review",
      validationIssues: [],
    }];
  }
}

export function createTailoringProvider(): TailoringProvider {
  const provider = (process.env.AI_PROVIDER ?? "mock").toLowerCase();
  if (provider === "mock") return new MockTailoringProvider();
  if (provider === "openai") return new OpenAiTailoringProvider(process.env.OPENAI_API_KEY ?? "", process.env.AI_MODEL ?? "gpt-4o-mini");
  if (provider === "gemini") return new GeminiTailoringProvider(process.env.GEMINI_API_KEY ?? "", process.env.AI_MODEL?.trim() || DEFAULT_GEMINI_MODEL);
  throw new Error("Unsupported AI_PROVIDER. Choose mock, openai, or gemini.");
}
