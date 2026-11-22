// Which frame speaks for the page. An application form may sit in a cross-origin frame (an embedded job board
// inside a company careers page); that frame answers RJF_PAGE_MOMENT for itself, while same-origin child frames
// answer "unknown" with scannedByParent. Pure, so the background's choice is unit-tested.
import type { MomentResult, PageMoment } from "./contracts";

export interface FrameMoment { frameId: number; moment: MomentResult; scannedByParent?: boolean }

/** Moments that say what the page wants, in the order they win when no frame shows a form. */
const NEXT_BEST: PageMoment[] = ["confirmation", "sign_in", "create_account", "verification", "closed", "email_apply", "chooser", "posting"];

/**
 * A CAPTCHA in any frame wins (the run pauses). Otherwise the frame showing a form or review page (the top frame
 * on a tie, else the one with the most questions), then a frame with a telling moment (top first), else the top.
 */
export function pickMomentFrame(frames: FrameMoment[]): FrameMoment | undefined {
  const usable = frames.filter((f) => !f.scannedByParent);
  const topFirst = (list: FrameMoment[]) => [...list].sort((a, b) => (a.frameId === 0 ? -1 : b.frameId === 0 ? 1 : a.frameId - b.frameId));
  const captcha = usable.find((f) => f.moment.moment === "captcha");
  if (captcha) return captcha;
  const forms = usable.filter((f) => f.moment.moment === "form" || f.moment.moment === "review");
  if (forms.length) {
    const top = forms.find((f) => f.frameId === 0);
    if (top) return top;
    return [...forms].sort((a, b) => b.moment.counts.inputs - a.moment.counts.inputs || a.frameId - b.frameId)[0];
  }
  for (const kind of NEXT_BEST) {
    const hit = topFirst(usable).find((f) => f.moment.moment === kind);
    if (hit) return hit;
  }
  return frames.find((f) => f.frameId === 0) ?? topFirst(usable)[0];
}

interface EntriesReply { ok?: boolean; added?: number; results?: unknown[]; reason?: string }

/** RJF_FILL_ENTRIES goes to every frame; the frame that found the section answers, else the first reason. */
export function pickEntriesReply(replies: Array<EntriesReply | undefined>): EntriesReply {
  const found = replies.find((r) => Array.isArray(r?.results) && r!.results!.length > 0);
  if (found) return found;
  return { ok: false, added: 0, results: [], reason: replies.find((r) => r?.reason && !/part of its parent/.test(r.reason))?.reason ?? "No such section on this page." };
}
