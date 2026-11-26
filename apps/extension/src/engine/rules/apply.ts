// Applies the rules data (bundled + validated remote) to one question verdict. Pure apart from reading the active
// rules. Rules can only ADD sensitivity; the synonym intent is a matching hint for normal questions only.
import type { DeclarationKind, QuestionClass } from "../../features/bot/contracts";
import { activeRules } from "./active";
import { isRuleSensitive, questionIntent } from "./synonyms";

export interface RulesVerdict { qclass: QuestionClass; declaration?: DeclarationKind; intent?: string }

export function withRules(signal: string, verdict: { qclass: QuestionClass; declaration?: DeclarationKind }, rules = activeRules()): RulesVerdict {
  if (verdict.qclass !== "normal") return verdict;
  if (isRuleSensitive(signal, rules)) return { qclass: "sensitive" };
  const intent = questionIntent(signal, rules);
  return intent ? { ...verdict, intent } : verdict;
}
