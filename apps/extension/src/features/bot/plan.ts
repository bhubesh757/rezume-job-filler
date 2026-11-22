// What Autopilot writes on one page, and what it must leave to the person. Pure (no chrome, no DOM).
import type { ResumeProfile } from "@rezume/contracts";
import { fieldLabel, mapFields, type SavedAnswer } from "../autofill/chrome-api";
import { findSavedAnswer } from "../autofill/corrections";
import type { AutopilotSettings, DeclarationKind, QuestionClass } from "./contracts";
import { classifyQuestion, declarationKind, findStandingAnswer, isGroupedTick, matchMulti, pickAgree, pickDecline, type BotField } from "./classify";

/** Value sent in RJF_FILL_FIELDS to tick a checkbox (declarations / opt-ins covered by a standing consent). */
export const TICK_VALUE = "true";

export type ItemSource = "profile" | "answer" | "standing" | "eeo_decline" | "consent" | "ai";
export interface PlanItem { fieldId: string; value: string; key?: string; source: ItemSource; label: string; required: boolean; qclass: QuestionClass; eeoDecline?: boolean }

export interface PagePlan {
  fill: PlanItem[];
  /** Required eligibility / legal / salary-history questions (and required secrets) without a saved answer. */
  sensitiveUnanswered: string[];
  /** Required declarations not covered by a standing consent. */
  consentsNeeded: string[];
  /** Required (or, with eeoFallback "pause", EEO) questions with no approved answer. */
  requiredUnanswered: string[];
  /** Normal required questions the rules could not answer: AI may help when the user allowed it. */
  aiCandidates: BotField[];
}

export interface PlanContext { profile: ResumeProfile; answers: SavedAnswer[]; settings: AutopilotSettings }

const isChoice = (f: BotField) => ["select", "radio", "combobox"].includes(f.kind ?? "") || f.inputType === "select" || f.inputType === "radio";
const isTick = (f: BotField) => f.kind === "checkbox" || f.inputType === "checkbox";
const questionOf = (f: BotField) => fieldLabel(f).split(" · ")[0].replace(/\s*\*\s*$/, "").slice(0, 160);

/** Profile/saved-answer values for normal questions, standing answers for sensitive/EEO, consents for declarations. */
export function planPage(fields: BotField[], ctx: PlanContext): PagePlan {
  const plan: PagePlan = { fill: [], sensitiveUnanswered: [], consentsNeeded: [], requiredUnanswered: [], aiCandidates: [] };
  const normal: BotField[] = [];
  const push = (f: BotField, value: string, source: ItemSource, qclass: QuestionClass, key?: string) =>
    plan.fill.push({ fieldId: f.id, value, source, qclass, label: questionOf(f), required: f.required, ...(key ? { key } : {}), ...(source === "eeo_decline" ? { eeoDecline: true } : {}) });

  for (const field of fields) {
    const qclass = classifyQuestion(field);
    const open = !field.hasValue;
    const q = questionOf(field);
    if (qclass === "secret") {
      // Never written. A required one stops the run: the person types it.
      if (field.required && open) plan.sensitiveUnanswered.push(q);
      continue;
    }
    if (!open) continue; // already answered (by the site, the person, or an earlier fill)
    if (qclass === "sensitive") {
      const saved = findStandingAnswer(ctx.answers, field);
      if (saved) push(field, saved.value, "standing", qclass);
      else if (field.required) plan.sensitiveUnanswered.push(q);
      continue;
    }
    if (qclass === "eeo") {
      const saved = findStandingAnswer(ctx.answers, field);
      if (saved) { push(field, saved.value, "standing", qclass); continue; }
      if (ctx.settings.eeoFallback === "decline") {
        // The engine picks the decline option itself (eeoDecline), also from dropdowns that load their choices lazily.
        if (isChoice(field) || isGroupedTick(field)) push(field, pickDecline(field.options) ?? "", "eeo_decline", qclass);
        else if (field.required) plan.requiredUnanswered.push(q);
      } else plan.requiredUnanswered.push(q);
      continue;
    }
    if (qclass === "declaration" || qclass === "marketing") {
      const kind: DeclarationKind = qclass === "marketing" ? "marketing" : declarationKind(field);
      const covered = kind !== "other" && ctx.settings.consents[kind] === true;
      const value = !covered ? undefined : isTick(field) ? TICK_VALUE : isChoice(field) ? pickAgree(field.options) : undefined;
      if (value) push(field, value, "consent", qclass);
      else if (field.required) plan.consentsNeeded.push(q);
      continue;
    }
    if (isTick(field)) {
      // A multi-choice tick-box question takes a saved answer ("A; B"); a lone checkbox is never ticked.
      const saved = isGroupedTick(field) ? findSavedAnswer(ctx.answers, q, 0.8) : undefined;
      const value = saved ? matchMulti(field.options, saved.answer.answer) : undefined;
      if (value) push(field, value, "answer", qclass);
      else if (field.required) plan.requiredUnanswered.push(q);
      continue;
    }
    normal.push(field);
  }

  const mapping = mapFields(normal, ctx.profile, ctx.answers);
  const chosen = new Set<string>();
  for (const c of mapping.candidates) {
    const field = normal.find((f) => f.id === c.fieldId);
    // Only confident matches (the same bar the panel pre-ticks at); everything else is left for the person.
    if (!field || !c.selected || !c.value.trim()) continue;
    chosen.add(field.id);
    push(field, c.value, c.source === "answer" ? "answer" : "profile", "normal", c.factKey);
  }
  for (const field of normal) {
    if (chosen.has(field.id) || !field.required) continue;
    plan.requiredUnanswered.push(questionOf(field));
    plan.aiCandidates.push(field);
  }
  return plan;
}

/** Signature of a page's questions, to notice that Next really moved on (or that the page changed under a pause). */
export function pageSignature(fields: Array<{ id: string; question?: string; label: string }>): string {
  return fields.map((f) => `${f.id}:${f.question ?? f.label}`).join("|");
}
