// Writes apps/ai/data/skill_vocabulary.json from packages/analysis/src/skills (the TypeScript list is the source).
// Run after editing the vocabulary:  pnpm --filter @rezume/api exec tsx ../../scripts/export-skill-vocabulary.ts
// apps/api/test/job-skills.test.ts fails while the JSON copy is out of date.
import { writeFileSync } from "node:fs";
import { SKILL_ENTRIES } from "../packages/analysis/src/skills/index.ts";

export const vocabularyJson = () => `${JSON.stringify({ schema: 1, entries: SKILL_ENTRIES }, null, 0).replace(/\},\{"name"/g, "},\n{\"name\"")}\n`;

if (process.argv[1]?.endsWith("export-skill-vocabulary.ts")) {
  writeFileSync(new URL("../apps/ai/data/skill_vocabulary.json", import.meta.url), vocabularyJson());
  process.stdout.write(`Wrote ${SKILL_ENTRIES.length} skills.\n`);
}
