import { describe, expect, it } from "vitest";
import { JOURNEY_ORDER, type JourneyStage, type QuestionCell } from "./contracts";
import {
  INITIAL_JOURNEY, jobKey, journeyReducer, primaryAction, rank, STAGE_COPY, stageProgress, STEP_TOTAL, stepCounter, stepNumber, totalFilled,
  type JourneyEvent, type JourneyState,
} from "./journeyState";

const JOB = { title: "SRE", company: "Acme", url: "https://jobs.acme.com/sre?ref=x" };
const cell = (fieldId: string, state: QuestionCell["state"] = "empty", extra: Partial<QuestionCell> = {}): QuestionCell => ({ fieldId, question: `Q ${fieldId}`, state, ...extra });
const at = (stage: JourneyStage, extra: Partial<JourneyState> = {}): JourneyState => ({ ...INITIAL_JOURNEY, stage, job: stage === "idle" ? undefined : JOB, ...extra });
const run = (events: JourneyEvent[], from: JourneyState = INITIAL_JOURNEY) => events.reduce(journeyReducer, from);

const FITS = { tailor: false as const, reason: "fits" as const };
const GAPS = { tailor: true as const, reason: "gaps" as const, missing: ["Go", "Kafka"] };

describe("journeyReducer: stage transitions (table)", () => {
  const table: Array<[string, JourneyState, JourneyEvent, JourneyStage]> = [
    ["idle + job_detected → detected", at("idle"), { type: "job_detected", job: JOB }, "detected"],
    ["idle + fit_ready without a job stays idle", at("idle"), { type: "fit_ready", fit: { matched: ["a"], missing: [] } }, "idle"],
    ["detected + fit_ready → fit", at("detected"), { type: "fit_ready", fit: { matched: ["a"], missing: [] } }, "fit"],
    ["fit + fit_ready stays fit", at("fit"), { type: "fit_ready", fit: { matched: [], missing: ["a"] } }, "fit"],
    ["fill + fit_ready does not go back", at("fill"), { type: "fit_ready", fit: { matched: [], missing: [] } }, "fill"],
    ["fit + tailor (gaps, no choice) → tailor", at("fit"), { type: "tailor_decided", decision: GAPS }, "tailor"],
    ["fit + tailor (gaps, choice tailor) → tailor", at("fit"), { type: "tailor_decided", decision: GAPS, choice: "tailor" }, "tailor"],
    ["fit + tailor (gaps, skip) → open", at("fit"), { type: "tailor_decided", decision: GAPS, choice: "skip" }, "open"],
    ["fit + tailor (fits) → open", at("fit"), { type: "tailor_decided", decision: FITS }, "open"],
    ["fit + tailor (fits) with a form → read", at("fit", { formCount: 5 }), { type: "tailor_decided", decision: FITS }, "read"],
    ["tailor + tailor skip → open", at("tailor"), { type: "tailor_decided", decision: GAPS, choice: "skip" }, "open"],
    ["detected + tailor (no description) → open", at("detected"), { type: "tailor_decided", decision: { tailor: false, reason: "no_description" } }, "open"],
    ["idle + tailor_decided stays idle", at("idle"), { type: "tailor_decided", decision: FITS }, "idle"],
    ["read + tailor_decided does not go back", at("read"), { type: "tailor_decided", decision: GAPS, choice: "tailor" }, "read"],
    ["review + tailor_decided does not go back", at("review"), { type: "tailor_decided", decision: FITS }, "review"],
    ["idle + form_open(3) → read", at("idle"), { type: "form_open", count: 3 }, "read"],
    ["detected + form_open(3) → read", at("detected"), { type: "form_open", count: 3 }, "read"],
    ["fit + form_open(3) → read (gate skipped)", at("fit"), { type: "form_open", count: 3 }, "read"],
    ["tailor + form_open(3) → read", at("tailor"), { type: "form_open", count: 3 }, "read"],
    ["open + form_open(3) → read", at("open"), { type: "form_open", count: 3 }, "read"],
    ["detected + form_open(0) → open", at("detected"), { type: "form_open", count: 0 }, "open"],
    ["idle + form_open(0) stays idle (no job)", at("idle"), { type: "form_open", count: 0 }, "idle"],
    ["fill + form_open(4) stays fill", at("fill"), { type: "form_open", count: 4 }, "fill"],
    ["your_move + form_open(0) stays your_move", at("your_move"), { type: "form_open", count: 0 }, "your_move"],
    ["submitted + form_open(4) stays submitted", at("submitted"), { type: "form_open", count: 4 }, "submitted"],
    ["idle + questions_read → read", at("idle"), { type: "questions_read", cells: [cell("a")] }, "read"],
    ["open + questions_read → read", at("open"), { type: "questions_read", cells: [cell("a")] }, "read"],
    ["submitted + questions_read stays submitted", at("submitted"), { type: "questions_read", cells: [cell("a")] }, "submitted"],
    ["read + fill_progress → fill", at("read", { cells: [cell("a")] }), { type: "fill_progress", fieldId: "a", question: "A", state: "filling" }, "fill"],
    ["idle + fill_progress → fill (Autopilot started it)", at("idle"), { type: "fill_progress", fieldId: "a", question: "A", state: "filling" }, "fill"],
    ["fill + fill_progress stays fill", at("fill", { cells: [cell("a", "filling")] }), { type: "fill_progress", fieldId: "a", question: "A", state: "filled" }, "fill"],
    ["your_move + fill_progress stays your_move", at("your_move", { cells: [cell("a")] }), { type: "fill_progress", fieldId: "a", question: "A", state: "done" }, "your_move"],
    ["submitted + fill_progress stays submitted", at("submitted"), { type: "fill_progress", fieldId: "a", question: "A", state: "filled" }, "submitted"],
    ["fill + fill_done, nothing to review → your_move", at("fill", { cells: [cell("a", "filled")] }), { type: "fill_done" }, "your_move"],
    ["fill + fill_done, a required left → review", at("fill", { cells: [cell("a", "filled"), cell("b", "required")] }), { type: "fill_done" }, "review"],
    ["fill + fill_done, an AI value → review", at("fill", { cells: [cell("a", "ai")] }), { type: "fill_done" }, "review"],
    ["fill + fill_done, a check → review", at("fill", { cells: [cell("a", "check")] }), { type: "fill_done" }, "review"],
    ["read + fill_done (nothing filled) → your_move", at("read", { cells: [cell("a", "filled")] }), { type: "fill_done" }, "your_move"],
    ["idle + fill_done stays idle", at("idle"), { type: "fill_done" }, "idle"],
    ["review + fill_done stays review", at("review", { cells: [cell("a", "required")] }), { type: "fill_done" }, "review"],
    ["your_move + fill_done stays your_move", at("your_move"), { type: "fill_done" }, "your_move"],
    ["submitted + fill_done stays submitted", at("submitted"), { type: "fill_done" }, "submitted"],
    ["review + last item answered → your_move", at("review", { cells: [cell("a", "required")] }), { type: "review_resolved", fieldId: "a", how: "answered" }, "your_move"],
    ["review + last item skipped → your_move", at("review", { cells: [cell("a", "check")] }), { type: "review_resolved", fieldId: "a", how: "skipped" }, "your_move"],
    ["review + one of two answered stays review", at("review", { cells: [cell("a", "required"), cell("b", "ai")] }), { type: "review_resolved", fieldId: "a", how: "answered" }, "review"],
    ["review + stop → your_move", at("review", { cells: [cell("a", "required"), cell("b", "ai")] }), { type: "review_resolved", how: "stop" }, "your_move"],
    ["read + review_resolved ignored", at("read", { cells: [cell("a", "required")] }), { type: "review_resolved", fieldId: "a", how: "answered" }, "read"],
    ["review + review via progress done → your_move", at("review", { cells: [cell("a", "required")] }), { type: "fill_progress", fieldId: "a", question: "A", state: "done" }, "your_move"],
    ["read + your_move → your_move", at("read"), { type: "your_move" }, "your_move"],
    ["fill + your_move → your_move", at("fill"), { type: "your_move" }, "your_move"],
    ["review + your_move → your_move", at("review"), { type: "your_move" }, "your_move"],
    ["idle + your_move stays idle", at("idle"), { type: "your_move" }, "idle"],
    ["submitted + your_move stays submitted", at("submitted"), { type: "your_move" }, "submitted"],
    ["your_move + submitted(site) → submitted", at("your_move"), { type: "submitted", method: "site" }, "submitted"],
    ["your_move + submitted(manual) → submitted", at("your_move"), { type: "submitted", method: "manual" }, "submitted"],
    ["review + submitted(manual) → submitted", at("review"), { type: "submitted", method: "manual" }, "submitted"],
    ["fill + submitted(autopilot) → submitted", at("fill"), { type: "submitted", method: "autopilot" }, "submitted"],
    ["idle without a job + submitted stays idle", at("idle"), { type: "submitted", method: "manual" }, "idle"],
    ["submitted + reset → idle", at("submitted"), { type: "reset" }, "idle"],
    ["review + reset → idle", at("review"), { type: "reset" }, "idle"],
  ];
  it.each(table)("%s", (_name, from, event, expected) => {
    expect(journeyReducer(from, event).stage).toBe(expected);
  });
});

describe("journeyReducer: data", () => {
  it("never mutates the input state", () => {
    const from = at("fill", { cells: [cell("a", "filling")] });
    const copy = structuredClone(from);
    journeyReducer(from, { type: "fill_progress", fieldId: "a", question: "A", state: "filled" });
    journeyReducer(from, { type: "fill_done" });
    expect(from).toEqual(copy);
  });

  it("returns the same object for an unknown event", () => {
    const from = at("read");
    expect(journeyReducer(from, { type: "nope" } as unknown as JourneyEvent)).toBe(from);
  });

  it("reset returns the initial state", () => {
    expect(journeyReducer(at("review", { cells: [cell("a")] }), { type: "reset" })).toEqual(INITIAL_JOURNEY);
  });

  it("ignores a job with neither url nor title", () => {
    const from = at("idle");
    expect(journeyReducer(from, { type: "job_detected", job: { title: "", company: "", url: "" } })).toBe(from);
  });

  it("a different job starts over at detected", () => {
    const from = at("review", { cells: [cell("a", "required")], formCount: 4 });
    const next = journeyReducer(from, { type: "job_detected", job: { title: "Other", company: "B", url: "https://b.com/job/2" } });
    expect(next.stage).toBe("detected");
    expect(next.cells).toEqual([]);
    expect(next.formCount).toBe(0);
    expect(next.job?.title).toBe("Other");
  });

  it("the same job (other query string) keeps the stage and merges details", () => {
    const from = at("fill", { job: { ...JOB, company: "" } });
    const next = journeyReducer(from, { type: "job_detected", job: { ...JOB, url: "https://jobs.acme.com/sre#apply", company: "Acme Inc" } });
    expect(next.stage).toBe("fill");
    expect(next.job?.company).toBe("Acme Inc");
  });

  it("the same job keeps earlier title when the new read has none", () => {
    const next = journeyReducer(at("detected"), { type: "job_detected", job: { ...JOB, title: "" } });
    expect(next.job?.title).toBe("SRE");
  });

  it("stores fit even when the stage does not move", () => {
    const fit = { matched: ["a"], missing: ["b"] };
    expect(journeyReducer(at("fill"), { type: "fit_ready", fit }).fit).toEqual(fit);
  });

  it("stores the tailor decision and choice", () => {
    const next = journeyReducer(at("fit"), { type: "tailor_decided", decision: GAPS, choice: "skip" });
    expect(next.tailor).toEqual(GAPS);
    expect(next.tailorChoice).toBe("skip");
  });

  it("form_open clamps bad counts to 0", () => {
    expect(journeyReducer(at("detected"), { type: "form_open", count: Number.NaN }).formCount).toBe(0);
    expect(journeyReducer(at("detected"), { type: "form_open", count: -3 }).formCount).toBe(0);
    expect(journeyReducer(at("detected"), { type: "form_open", count: 2.7 }).formCount).toBe(2);
  });

  it("questions_read sets cells and page 1", () => {
    const next = journeyReducer(at("open"), { type: "questions_read", cells: [cell("a"), cell("b")] });
    expect(next.cells).toHaveLength(2);
    expect(next.page).toBe(1);
  });

  it("a new form page after filling goes back to read and keeps the running total", () => {
    const from = at("your_move", { page: 1, cells: [cell("a", "filled"), cell("b", "done"), cell("c", "required")], skipped: ["c"] });
    const next = journeyReducer(from, { type: "questions_read", cells: [cell("d"), cell("e")] });
    expect(next.stage).toBe("read");
    expect(next.page).toBe(2);
    expect(next.filledBefore).toBe(2);
    expect(next.skipped).toEqual([]);
    expect(totalFilled(next)).toBe(2);
  });

  it("a rescan of the same page after filling does not bump the page", () => {
    const from = at("your_move", { page: 1, cells: [cell("a", "filled"), cell("b", "required")] });
    const next = journeyReducer(from, { type: "questions_read", cells: [cell("a"), cell("b", "required")] });
    expect(next.page).toBe(1);
    expect(next.filledBefore).toBe(0);
    expect(next.stage).toBe("read");
  });

  it("fill_progress appends a question it had not seen", () => {
    const next = journeyReducer(at("read", { cells: [cell("a")] }), { type: "fill_progress", fieldId: "z", question: "Zed", state: "filled", source: "profile" });
    expect(next.cells.map((c) => c.fieldId)).toEqual(["a", "z"]);
    expect(next.cells[1].source).toBe("profile");
  });

  it("fill_progress matches a frame-prefixed cell by its local id", () => {
    const next = journeyReducer(at("read", { cells: [cell("0|rjf-1")] }), { type: "fill_progress", fieldId: "rjf-1", question: "A", state: "filled" });
    expect(next.cells).toHaveLength(1);
    expect(next.cells[0].state).toBe("filled");
  });

  it("fill_progress keeps the largest elapsed time", () => {
    let s = at("read", { cells: [cell("a"), cell("b")] });
    s = journeyReducer(s, { type: "fill_progress", fieldId: "a", question: "A", state: "filled", elapsedMs: 900 });
    s = journeyReducer(s, { type: "fill_progress", fieldId: "b", question: "B", state: "filled", elapsedMs: 400 });
    expect(s.elapsedMs).toBe(900);
  });

  it("fill_progress without a field id is ignored", () => {
    const from = at("read");
    expect(journeyReducer(from, { type: "fill_progress", fieldId: "", question: "", state: "filled" })).toBe(from);
  });

  it("fill_done turns fields stuck in filling into check", () => {
    const next = journeyReducer(at("fill", { cells: [cell("a", "filling")] }), { type: "fill_done" });
    expect(next.cells[0].state).toBe("check");
    expect(next.stage).toBe("review");
  });

  it("fill_done turns required fields left empty into required", () => {
    const next = journeyReducer(at("fill", { cells: [cell("a", "empty", { required: true }), cell("b", "empty")] }), { type: "fill_done" });
    expect(next.cells.map((c) => c.state)).toEqual(["required", "empty"]);
  });

  it("fill_done records elapsed time", () => {
    expect(journeyReducer(at("fill"), { type: "fill_done", elapsedMs: 9400 }).elapsedMs).toBe(9400);
  });

  it("fill_done after a Stop in review goes straight to your_move", () => {
    const from = at("fill", { reviewStopped: true, cells: [cell("a", "required")] });
    expect(journeyReducer(from, { type: "fill_done" }).stage).toBe("your_move");
  });

  it("review answered marks the cell done by the user", () => {
    const next = journeyReducer(at("review", { cells: [cell("a", "required"), cell("b", "ai")] }), { type: "review_resolved", fieldId: "a", how: "answered" });
    expect(next.cells[0]).toMatchObject({ state: "done", source: "user" });
  });

  it("review skip records the id once", () => {
    let s = at("review", { cells: [cell("a", "required"), cell("b", "ai")] });
    s = journeyReducer(s, { type: "review_resolved", fieldId: "a", how: "skipped" });
    const again = journeyReducer(s, { type: "review_resolved", fieldId: "a", how: "skipped" });
    expect(again).toBe(s);
    expect(s.skipped).toEqual(["a"]);
  });

  it("review answered for an unknown field changes nothing", () => {
    const from = at("review", { cells: [cell("a", "required")] });
    expect(journeyReducer(from, { type: "review_resolved", fieldId: "zz", how: "answered" })).toBe(from);
  });

  it("review resolved without a field id (not stop) changes nothing", () => {
    const from = at("review", { cells: [cell("a", "required")] });
    expect(journeyReducer(from, { type: "review_resolved", how: "answered" })).toBe(from);
  });

  it("stop during fill keeps filling but skips review afterwards", () => {
    const s = journeyReducer(at("fill", { cells: [cell("a", "ai")] }), { type: "review_resolved", how: "stop" });
    expect(s.stage).toBe("fill");
    expect(journeyReducer(s, { type: "fill_done" }).stage).toBe("your_move");
  });

  it("submitted records the method and time, and the first one wins", () => {
    const s = journeyReducer(at("your_move"), { type: "submitted", method: "manual", at: "2026-11-26T10:00:00.000Z" });
    expect(s.submitted).toEqual({ method: "manual", at: "2026-11-26T10:00:00.000Z" });
    expect(journeyReducer(s, { type: "submitted", method: "site" })).toBe(s);
  });

  it("submitted fills in the time when none is given", () => {
    const s = journeyReducer(at("your_move"), { type: "submitted", method: "site" });
    expect(Number.isNaN(Date.parse(s.submitted?.at ?? ""))).toBe(false);
  });

  it("a full happy path walks every stage in order", () => {
    const stages: JourneyStage[] = [];
    let s = INITIAL_JOURNEY;
    const events: JourneyEvent[] = [
      { type: "job_detected", job: JOB },
      { type: "fit_ready", fit: { matched: ["a"], missing: ["b", "c"] } },
      { type: "tailor_decided", decision: GAPS },
      { type: "tailor_decided", decision: GAPS, choice: "skip" },
      { type: "form_open", count: 2 },
      { type: "questions_read", cells: [cell("a"), cell("b", "required")] },
      { type: "fill_progress", fieldId: "a", question: "A", state: "filling", elapsedMs: 10 },
      { type: "fill_progress", fieldId: "a", question: "A", state: "filled", elapsedMs: 300 },
      { type: "fill_done", elapsedMs: 320 },
      { type: "review_resolved", fieldId: "b", how: "answered" },
      { type: "submitted", method: "site" },
    ];
    for (const e of events) { s = journeyReducer(s, e); if (stages.at(-1) !== s.stage) stages.push(s.stage); }
    expect(stages).toEqual(["detected", "fit", "tailor", "open", "read", "fill", "review", "your_move", "submitted"]);
    expect(totalFilled(s)).toBe(2);
  });

  it("stages never move backwards without reset or a new job (random walk)", () => {
    const events: JourneyEvent[] = [
      { type: "fit_ready", fit: { matched: [], missing: ["x"] } }, { type: "tailor_decided", decision: GAPS }, { type: "form_open", count: 3 },
      { type: "fill_progress", fieldId: "a", question: "A", state: "filled" }, { type: "fill_done" }, { type: "your_move" },
      { type: "review_resolved", fieldId: "a", how: "skipped" }, { type: "form_open", count: 0 },
    ];
    let s = run([{ type: "job_detected", job: JOB }]);
    let seed = 7;
    for (let i = 0; i < 200; i += 1) {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      const next = journeyReducer(s, events[seed % events.length]);
      expect(rank(next.stage)).toBeGreaterThanOrEqual(rank(s.stage));
      s = next;
    }
  });
});

describe("step indicator and copy", () => {
  it.each(JOURNEY_ORDER.map((s, i) => [s, i + 1] as const))("%s is step %i", (stage, n) => {
    expect(stepNumber(stage)).toBe(n);
    expect(stepCounter(stage)).toBe(`Step ${n} of ${STEP_TOTAL}`);
  });

  it("idle has no step", () => {
    expect(stepNumber("idle")).toBe(0);
    expect(stepCounter("idle")).toBe("No application yet");
    expect(stageProgress("idle")).toBe(0);
  });

  it("progress grows with each stage and ends at 1", () => {
    const values = JOURNEY_ORDER.map(stageProgress);
    for (let i = 1; i < values.length; i += 1) expect(values[i]).toBeGreaterThan(values[i - 1]);
    expect(values.at(-1)).toBe(1);
  });

  it("every stage has short copy", () => {
    for (const stage of ["idle", ...JOURNEY_ORDER] as JourneyStage[]) {
      expect(STAGE_COPY[stage].title.length).toBeGreaterThan(0);
      expect(STAGE_COPY[stage].title.length).toBeLessThanOrEqual(24);
      expect(STAGE_COPY[stage].detail.length).toBeGreaterThan(0);
    }
  });

  it("jobKey ignores query, fragment, trailing slash and case", () => {
    expect(jobKey("https://Jobs.Acme.com/SRE/?a=1#x")).toBe(jobKey("https://jobs.acme.com/sre"));
    expect(jobKey("not a url ")).toBe("not a url");
  });
});

describe("primaryAction", () => {
  const table: Array<[JourneyState, { readyToFill?: number }, string, string]> = [
    [at("idle"), {}, "scan", "Check this page"],
    [at("detected"), {}, "read_job", "Read the job"],
    [at("fit", { tailor: GAPS }), {}, "tailor", "Tailor a copy"],
    [at("fit", { tailor: FITS }), {}, "continue", "Continue"],
    [at("fit"), {}, "continue", "Continue"],
    [at("tailor"), {}, "continue", "Continue to the form"],
    [at("open"), {}, "open_form", "Open the application"],
    [at("open", { formCount: 3 }), {}, "scan", "Read the questions"],
    [at("read"), { readyToFill: 0 }, "scan", "Read the questions"],
    [at("read"), { readyToFill: 1 }, "fill", "Fill 1 answer"],
    [at("read"), { readyToFill: 12 }, "fill", "Fill 12 answers"],
    [at("fill"), {}, "stop", "Stop"],
    [at("review"), {}, "go_to_field", "Go to field"],
    [at("your_move"), {}, "sent_myself", "I sent it myself"],
    [at("submitted"), {}, "next_job", "Start the next one"],
  ];
  it.each(table)("%# → %s", (state, ctx, id, label) => {
    expect(primaryAction(state, ctx)).toEqual({ id, label });
  });
});
