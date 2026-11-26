// Job-skill extraction shared by the extension (local fallback), the API (mock provider + LLM post-validation).
export { SKILL_VOCABULARY, type SkillCategory } from "./vocabulary.js";
export {
  MAX_JOB_SKILLS, SKILL_ENTRIES, canonicalSkill, extractSkills, findSkillEntry, mentionsSkill, parseEntry, validateSkills,
  type ExtractOptions, type ExtractedSkill, type SkillCandidate, type SkillEntry, type SkillForm,
} from "./extract.js";
