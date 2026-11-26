import { describe, expect, it } from "vitest";
import { autopilotEvents, formDetectedEvent } from "./autopilotBridge";

describe("autopilotEvents", () => {
  const base = { url: "https://jobs.acme.com/1", title: "SRE", company: "Acme" };
  const job = { type: "job_detected", job: { url: base.url, title: "SRE", company: "Acme" } };
  it("a confirmed run is submitted by Autopilot", () => {
    expect(autopilotEvents({ ...base, state: "done", submittedAt: "t1", confirmedAt: "t2" })).toEqual([job, { type: "submitted", method: "autopilot", at: "t2" }]);
  });
  it("a done run without a submit hands over to the user", () => { expect(autopilotEvents({ ...base, state: "done" }).at(-1)).toEqual({ type: "your_move" }); });
  it("ready to submit → fill done, your move", () => { expect(autopilotEvents({ state: "ready_to_submit" })).toEqual([{ type: "fill_done" }, { type: "your_move" }]); });
  it("assist pause → your move", () => { expect(autopilotEvents({ state: "paused", pause: { reason: "assist_mode" } }).at(-1)).toEqual({ type: "your_move" }); });
  it("other pauses end the fill (review shows what's left)", () => { expect(autopilotEvents({ state: "paused", pause: { reason: "required_unanswered" } })).toEqual([{ type: "fill_done" }]); });
  it("detecting reports the job", () => { expect(autopilotEvents({ ...base, state: "detecting" })).toEqual([job]); });
  it.each(["filling", "reading", "stopped", "failed"])("%s gives nothing", (state) => { expect(autopilotEvents({ state })).toEqual([]); });
  it("ignores missing runs", () => { expect(autopilotEvents(undefined)).toEqual([]); expect(autopilotEvents({})).toEqual([]); });
});

describe("formDetectedEvent", () => {
  it("active tab with questions", () => { expect(formDetectedEvent({ type: "RJF_FORM_DETECTED", active: true, count: 7 })).toEqual({ type: "form_open", count: 7 }); });
  it("active tab without a form", () => { expect(formDetectedEvent({ type: "RJF_FORM_DETECTED", active: true })).toEqual({ type: "form_open", count: 0 }); });
  it("another tab", () => { expect(formDetectedEvent({ type: "RJF_FORM_DETECTED", active: false, count: 3 })).toBeUndefined(); });
  it("another message", () => { expect(formDetectedEvent({ type: "RJF_FILL_PROGRESS", active: true })).toBeUndefined(); });
});
