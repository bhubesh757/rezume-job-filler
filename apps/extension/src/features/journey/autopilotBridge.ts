// Maps an Autopilot run update (RJF_AUTOPILOT_UPDATE) and the page's form signal onto journey events. Pure.
import type { JourneyEvent } from "./journeyState";

interface RunLike { state?: string; pause?: { reason?: string }; submittedAt?: string; confirmedAt?: string; url?: string; title?: string; company?: string }

/** Journey events for one Autopilot update, in order. Unknown or partial runs give none. */
export function autopilotEvents(run: RunLike | undefined): JourneyEvent[] {
  if (!run || typeof run.state !== "string") return [];
  const job = run.url ? [{ type: "job_detected" as const, job: { url: run.url, title: run.title ?? "", company: run.company ?? "" } }] : [];
  switch (run.state) {
    case "done":
      return run.submittedAt || run.confirmedAt ? [...job, { type: "submitted", method: "autopilot", at: run.confirmedAt ?? run.submittedAt }] : [...job, { type: "your_move" }];
    case "ready_to_submit":
      return [...job, { type: "fill_done" }, { type: "your_move" }];
    case "paused":
      // In Assist mode (and whenever it stops short of submitting), the next press is the user's.
      return run.pause?.reason === "assist_mode" ? [...job, { type: "fill_done" }, { type: "your_move" }] : [...job, { type: "fill_done" }];
    case "detecting":
    case "opening":
      return job;
    default:
      return [];
  }
}

/** RJF_FORM_DETECTED for the active tab → form_open. Other tabs and malformed messages give nothing. */
export function formDetectedEvent(m: Record<string, unknown>): JourneyEvent | undefined {
  if (m.type !== "RJF_FORM_DETECTED" || m.active !== true) return undefined;
  const count = typeof m.count === "number" && Number.isFinite(m.count) ? m.count : 0;
  return { type: "form_open", count };
}
