// The rules the page engine uses right now: the bundled defaults, optionally overlaid by a remote bundle that the
// background cached in storage. Page-engine side only (content.js): the background and panel must not import this.
import bundledJson from "../../rules/default-rules.json";
import { mergeRulesDetailed, type RulesCacheEntry, type RulesData } from "./validate";

const BUNDLED = bundledJson as unknown as RulesData;
let active: RulesData = BUNDLED;

/** The rules shipped with this build (src/rules/default-rules.json). */
export const bundledRules = (): RulesData => BUNDLED;
/** The rules in force (bundled unless a valid remote bundle was applied). */
export const activeRules = (): RulesData => active;
export function setActiveRules(bundle: RulesData): void { active = bundle; }
export function resetActiveRules(): void { active = BUNDLED; }

export interface AppliedRules { usedRemote: boolean; version: string; errors: string[] }

/**
 * Applies a storage cache entry (chrome.storage.local[RULES_CACHE_KEY]). The cached bundle is validated again and
 * merged over the bundled rules; anything missing, malformed or invalid leaves the bundled rules in force.
 */
export function applyCachedRules(entry: unknown): AppliedRules {
  const bundle = entry && typeof entry === "object" ? (entry as Partial<RulesCacheEntry>).bundle : undefined;
  const merged = mergeRulesDetailed(BUNDLED, bundle);
  active = merged.bundle;
  return { usedRemote: merged.usedRemote, version: merged.bundle.version, errors: merged.errors };
}

/** Reads the cache through `get` (e.g. chrome.storage.local.get) and applies it; any error keeps the bundled rules. */
export async function loadCachedRules(get: (key: string) => Promise<Record<string, unknown>>, key: string): Promise<AppliedRules> {
  try {
    return applyCachedRules((await get(key))?.[key]);
  } catch {
    active = BUNDLED;
    return { usedRemote: false, version: BUNDLED.version, errors: ["storage unavailable"] };
  }
}
