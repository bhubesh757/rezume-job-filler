// Review queue (#8, panel side): one question at a time, highest priority first. Pure helpers over the contract's reviewQueue().
import { reviewQueue, type JumpChipRequest, type QuestionCell, type UserValue } from "./contracts";
import { sameField } from "./questionGrid";

export interface ReviewView {
  /** The question to look at now (undefined when nothing is left). */
  current?: QuestionCell;
  /** How many are left, including the current one. */
  remaining: number;
  /** The queue after skips, in order. */
  queue: QuestionCell[];
}

/** The queue minus fields the user skipped. Skipped ids may be with or without the frame prefix. */
export function reviewView(cells: QuestionCell[], skipped: readonly string[] = []): ReviewView {
  const queue = reviewQueue(cells).filter((c) => !skipped.some((id) => sameField(id, c.fieldId)));
  return { current: queue[0], remaining: queue.length, queue };
}

/** Why a question is in the queue. Our own wording. */
export function reviewReason(cell: Pick<QuestionCell, "state" | "confidence">): string {
  if (cell.state === "required") return "Required, and there is no saved answer";
  if (cell.state === "ai") return "AI suggested this. Check it reads right";
  if (cell.state === "check") {
    return typeof cell.confidence === "number" && cell.confidence < 0.65 ? "Unsure match. Check the value" : "Filled, but worth a second look";
  }
  return "Needs a look";
}

const short = (text: string, max = 70) => {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

/** "3 left · Next: Notice period · Required, and there is no saved answer" or "All reviewed". */
export function reviewLine(view: ReviewView): string {
  if (!view.current) return "All reviewed";
  return `${view.remaining} left · Next: ${short(view.current.question || "Question")} · ${reviewReason(view.current)}`;
}

/** Field ids in the queue that the user has now answered on the page (from RJF_USER_VALUES). */
export function resolvedByUser(queue: QuestionCell[], values: UserValue[]): string[] {
  return queue.filter((c) => values.some((v) => sameField(v.fieldId, c.fieldId) && v.value.trim().length > 0)).map((c) => c.fieldId);
}

/** Panel → background message for the on-page "go to" chip (background forwards it as RJF_JUMP_CHIP). */
export function jumpChipMessage(view: ReviewView): (Omit<JumpChipRequest, "type"> & { type: "RJF_JUMP_CHIP_ACTIVE_TAB" }) | undefined {
  if (!view.current) return undefined;
  return { type: "RJF_JUMP_CHIP_ACTIVE_TAB", fieldId: view.current.fieldId, label: short(view.current.question || "Question", 48), remaining: view.remaining };
}

/** True when the current question changed between two views (so the panel moves the chip / focus). */
export function advanced(before: ReviewView, after: ReviewView): boolean {
  return (before.current?.fieldId ?? "") !== (after.current?.fieldId ?? "");
}
