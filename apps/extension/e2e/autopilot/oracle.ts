// QA self-test only (`pnpm e2e autopilot --oracle`): stand-in answers for RJF_PAGE_MOMENT and RJF_SUBMIT_PAGE,
// taken from the fixtures' own expectations, so the fixtures, the mini runner and the checks can be exercised
// before the real engine handlers exist. It never runs in a normal autopilot run, and it is not an engine.
import type { MomentResult, SubmitResult } from "../../src/features/bot/contracts.ts";

type Listener = (message: Record<string, unknown>, sender: unknown, respond: (value: unknown) => void) => unknown;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const visible = (el: Element) => { const s = el.ownerDocument.defaultView!.getComputedStyle(el); return el.getClientRects().length > 0 && s.visibility !== "hidden" && s.display !== "none"; };
const docs = (): Document[] => {
  const out: Document[] = [document];
  for (let i = 0; i < out.length; i += 1) for (const f of Array.from(out[i].querySelectorAll("iframe"))) { try { if (f.contentDocument && visible(f)) out.push(f.contentDocument); } catch { /* cross-origin */ } }
  return out;
};
const text = (el: Element) => ((el as HTMLInputElement).value && el.tagName === "INPUT" ? (el as HTMLInputElement).value : el.textContent ?? "").replace(/\s+/g, " ").trim();
const submitControl = () => docs().flatMap((d) => Array.from(d.querySelectorAll("button, input[type=submit]"))).filter(visible).find((b) => /^submit( application)?$/i.test(text(b)));

/** Messages the oracle answers instead of the engine (the engine never sees them in --oracle mode). */
export function oracleHandles(message: Record<string, unknown>, moments: Record<string, { moment: string }>, currentPage: () => string): boolean {
  if (message.type === "RJF_PAGE_MOMENT" || message.type === "RJF_SUBMIT_PAGE" || message.type === "RJF_CONTINUE_PAGE") return true;
  return message.type === "RJF_OPEN_APPLICATION" && moments[currentPage()]?.moment === "chooser";
}

export function oracleListener(moments: Record<string, { moment: string; ats: string }>, currentPage: () => string): Listener {
  const moment = (): MomentResult => {
    const m = moments[currentPage()] ?? { moment: "unknown", ats: "generic" };
    const errors = docs().flatMap((d) => Array.from(d.querySelectorAll("[role=alert]"))).filter(visible).map(text).filter(Boolean).slice(0, 3);
    const submit = ["form", "review"].includes(m.moment) ? submitControl() : undefined;
    return { moment: m.moment as MomentResult["moment"], ats: m.ats as MomentResult["ats"], confidence: "high", signals: ["oracle"], counts: { inputs: 0, required: 0, requiredEmpty: 0, buttons: 0 }, submitLabel: submit ? text(submit) : undefined, errors };
  };
  return (message, _sender, respond) => {
    if (message.type === "RJF_PAGE_MOMENT") { respond(moment()); return false; }
    if (message.type === "RJF_SUBMIT_PAGE") {
      const b = submitControl() as HTMLElement | undefined;
      if (!message.gateToken || !b) { respond({ ok: false, outcome: "refused", reason: "no submit control" } satisfies SubmitResult); return false; }
      const pressed = text(b);
      b.click();
      void sleep(900).then(() => {
        const challenge = docs().some((d) => { const c = d.getElementById("challenge"); return Boolean(c && !c.hidden); });
        const m = moment();
        respond((challenge ? { ok: true, outcome: "captcha", pressed } : m.moment === "confirmation" ? { ok: true, outcome: "confirmed", pressed }
          : m.errors.length ? { ok: true, outcome: "validation_error", pressed, errors: m.errors } : { ok: true, outcome: "step_advanced", pressed }) satisfies SubmitResult);
      });
      return true;
    }
    if (message.type === "RJF_CONTINUE_PAGE") {
      const b = docs().flatMap((d) => Array.from(d.querySelectorAll("button, input[type=button]"))).filter(visible).find((x) => /^(save and continue|next|continue)$/i.test(text(x))) as HTMLElement | undefined;
      if (b) b.click();
      respond(b ? { ok: true, clicked: text(b) } : { ok: false, reason: "oracle: no Next control" });
      return false;
    }
    if (message.type === "RJF_OPEN_APPLICATION") {
      const b = docs().flatMap((d) => Array.from(d.querySelectorAll("button"))).filter(visible).find((x) => /^apply manually$/i.test(text(x)));
      if (b) b.click();
      respond(b ? { ok: true, clicked: text(b), navigating: false } : { ok: false, reason: "oracle: no Apply Manually" });
      return false;
    }
    return false;
  };
}
