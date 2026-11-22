// Autopilot run controller: the state machine against a fake browser (pages, moments, fills, submit).
import { describe, expect, it } from "vitest";
import { createSampleProfile } from "../resume/storage.ts";
import { APPLICATIONS_KEY, type ApplicationRecord } from "../application/tracker.ts";
import type { FileFieldDescriptor, ResumeVersion } from "../library/types.ts";
import type { SavedAnswer } from "../autofill/chrome-api.ts";
import { AUTOPILOT_RUNS_KEY, DEFAULT_AUTOPILOT_SETTINGS, type AutopilotRun, type AutopilotSettings, type MomentResult, type PageMoment, type SubmitOutcome, type SubmitRequest } from "./contracts.ts";
import type { BotField } from "./classify.ts";
import { AUTOPILOT_LIVE_KEY } from "./store.ts";
import { AutopilotController, NoAccessError, type BotDeps, type Notice, type PagePort, type StorageArea } from "./runner.ts";

// ---------- fakes ----------

interface FakePage {
  url: string;
  moment: PageMoment;
  fields?: BotField[];
  fileFields?: FileFieldDescriptor[];
  submitLabel?: string;
  /** Page index after Next (continue) or after a confirmed Submit. */
  next?: number;
  /** Page index after Apply. */
  open?: number;
  submit?: SubmitOutcome;
  /** Repeating sections on the page, with how many entries they already show. */
  sections?: Partial<Record<"experience" | "education" | "websites", number>>;
}

const field = (id: string, question: string, extra: Partial<BotField> = {}): BotField =>
  ({ id, label: question, question, inputType: "text", kind: "text", required: true, hasValue: false, ...extra });

class FakeBrowser {
  current = 0;
  filled: Record<string, string> = {};
  submits: SubmitRequest[] = [];
  attached: string[] = [];
  opens = 0;
  failFill = new Set<string>();
  noAccess = false;
  entries: Record<string, number> = {};
  items: Array<{ fieldId: string; value: string; eeoDecline?: boolean }> = [];
  constructor(public pages: FakePage[]) {}
  get page() { return this.pages[this.current]; }
  moment(): MomentResult {
    const p = this.page;
    const fields = p.fields ?? [];
    return {
      moment: p.moment, ats: "greenhouse", confidence: "high", signals: [p.moment],
      counts: { inputs: fields.length, required: fields.filter((f) => f.required).length, requiredEmpty: fields.filter((f) => f.required && !f.hasValue && f.qclass !== "secret").length, buttons: 2 },
      ...(p.submitLabel ? { submitLabel: p.submitLabel } : {}), errors: [],
    };
  }
  port(): PagePort {
    return {
      tab: async (tabId) => (tabId === 7 ? { url: this.page.url, title: "Platform Engineer", active: true } : undefined),
      moment: async () => { if (this.noAccess) throw new NoAccessError("no access"); return this.moment(); },
      scan: async () => ({ fields: (this.page.fields ?? []).map((f) => ({ ...f })), fileFields: (this.page.fileFields ?? []).map((f) => ({ ...f, currentFiles: [...f.currentFiles] })), pageTitle: "Apply" }),
      fill: async (_tab, items) => { this.items.push(...items); return items.map((item) => {
        const f = this.page.fields?.find((x) => x.id === item.fieldId);
        if (!f || this.failFill.has(item.fieldId)) return { fieldId: item.fieldId, ok: false, reason: "not kept" };
        f.hasValue = true; this.filled[item.fieldId] = item.value || (item.eeoDecline ? "(declined)" : "");
        return { fieldId: item.fieldId, ok: true };
      }); },
      finish: async () => undefined,
      fillEntries: async (_tab, section, entries) => {
        const want = this.page.sections?.[section];
        if (want === undefined) return { ok: false, added: 0, results: [], reason: "No such section." };
        this.entries[section] = entries.length;
        return { ok: true, added: Math.max(0, entries.length - want), results: entries.map((_, index) => ({ index, ok: true, action: index < want ? "filled" as const : "added" as const, filled: ["Job title", "Company"], failed: index === 0 ? [{ question: "Start date", reason: "no match" }] : [] })) };
      },
      attach: async (_tab, fieldId, file) => {
        const f = this.page.fileFields?.find((x) => x.id === fieldId);
        if (!f) return { ok: false, manual: true, reason: "gone" };
        f.currentFiles = [file.fileName]; this.attached.push(file.fileName);
        return { ok: true, attachedName: file.fileName };
      },
      continuePage: async () => {
        if (this.page.next === undefined || this.page.submitLabel) return { ok: false, reason: "No single Next button." };
        this.current = this.page.next; return { ok: true, clicked: "Next" };
      },
      openApplication: async () => {
        if (this.page.open === undefined) return { ok: false, reason: "No Apply button." };
        this.opens += 1; this.current = this.page.open; return { ok: true, clicked: "Apply", navigating: true };
      },
      submit: async (_tab, request) => {
        this.submits.push(request);
        const outcome = this.page.submit ?? "confirmed";
        if (outcome === "confirmed" && this.page.next !== undefined) this.current = this.page.next;
        return { ok: outcome === "confirmed", outcome, pressed: this.page.submitLabel };
      },
      jobInfo: async () => ({ title: "Platform Engineer", company: "Acme Example", url: this.pages[0].url, description: "Build things." }),
      status: async () => undefined,
    };
  }
}

class FakeArea implements StorageArea {
  data: Record<string, unknown> = {};
  async get(key: string) { return key in this.data ? { [key]: structuredClone(this.data[key]) } : {}; }
  async set(items: Record<string, unknown>) { Object.assign(this.data, structuredClone(items)); }
}

const resume: ResumeVersion = {
  id: "r1", rootId: "r1", name: "Riley CV", origin: "uploaded", status: "approved", createdAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-01T00:00:00Z",
  file: { fileName: "Riley_Chen.pdf", mimeType: "application/pdf", size: 3, dataBase64: "AAAA" },
};
const NOW = Date.parse("2026-11-22T15:00:00Z");

interface Setup {
  settings?: Partial<AutopilotSettings>;
  answers?: SavedAnswer[];
  applications?: ApplicationRecord[];
  history?: AutopilotRun[];
  withResume?: boolean;
  session?: FakeArea;
  local?: FakeArea;
}

function setup(browser: FakeBrowser, opts: Setup = {}) {
  const session = opts.session ?? new FakeArea();
  const local = opts.local ?? new FakeArea();
  if (opts.applications) local.data[APPLICATIONS_KEY] = opts.applications;
  if (opts.history) local.data[AUTOPILOT_RUNS_KEY] = opts.history;
  const notices: Notice[] = [];
  const updates: AutopilotRun[] = [];
  let n = 0;
  let clock = NOW;
  const settings: AutopilotSettings = { ...DEFAULT_AUTOPILOT_SETTINGS, mode: "autopilot", minGapSeconds: 90, ...opts.settings };
  const profile = createSampleProfile();
  const deps: BotDeps = {
    page: browser.port(),
    data: {
      settings: async () => settings,
      autofill: async () => ({ autoDetect: true, autoOpenApply: true, useAi: false }),
      profile: async () => profile,
      answers: async () => opts.answers ?? [],
      resume: async () => (opts.withResume === false ? undefined : resume),
      applications: async () => (local.data[APPLICATIONS_KEY] as ApplicationRecord[] | undefined) ?? [],
      saveApplications: async (list) => { local.data[APPLICATIONS_KEY] = list; },
    },
    session, local,
    now: () => clock,
    id: () => `id-${++n}`,
    sleep: async (ms) => { clock += ms; }, // virtual time: waits pass instantly
    notify: (x) => notices.push(x),
    broadcast: (run) => updates.push(structuredClone(run)),
    watchPaused: false,
  };
  const controller = new AutopilotController(deps);
  return { controller, notices, updates, session, local, deps };
}

async function run(browser: FakeBrowser, opts: Setup = {}) {
  const s = setup(browser, opts);
  const started = await s.controller.start(7);
  await s.controller.whenIdle();
  const live = await s.controller.status(7);
  const history = (s.local.data[AUTOPILOT_RUNS_KEY] as AutopilotRun[] | undefined) ?? [];
  return { ...s, started, live, last: live ?? history[0] };
}

const resumeField: FileFieldDescriptor = { id: "file-1", label: "Resume/CV", multiple: false, required: true, looksLikeResume: true, currentFiles: [] };
const sponsorship = () => field("q-sponsor", "Will you now or in the future require visa sponsorship?", { kind: "radio", inputType: "radio", options: ["Yes", "No"] });

/** posting → page 1 (name, email) → page 2 (sponsorship, résumé, Submit) → confirmation. */
function happyPages(): FakePage[] {
  return [
    { url: "https://boards.greenhouse.io/acme/jobs/1001", moment: "posting", open: 1 },
    { url: "https://boards.greenhouse.io/acme/jobs/1001/apply", moment: "form", next: 2, fields: [
      field("q-first", "First name", { autocomplete: "given-name" }),
      field("q-email", "Email", { inputType: "email", autocomplete: "email" }),
    ] },
    { url: "https://boards.greenhouse.io/acme/jobs/1001/apply", moment: "form", submitLabel: "Submit application", next: 3, fields: [sponsorship()], fileFields: [{ ...resumeField }] },
    { url: "https://boards.greenhouse.io/acme/jobs/1001/thanks", moment: "confirmation" },
  ];
}
const sponsorAnswer: SavedAnswer = { id: "a1", question: "Do you require sponsorship for employment visa status?", answer: "No", updatedAt: "2026-11-01T00:00:00Z" };

// ---------- tests ----------

describe("Autopilot run controller", () => {
  it("happy path: opens, fills two pages, attaches the résumé, submits once through the gate, records the application", async () => {
    const browser = new FakeBrowser(happyPages());
    const { last, notices, local, live } = await run(browser, { answers: [sponsorAnswer] });
    expect(live).toBeUndefined(); // finished runs leave the live set
    expect(last.state).toBe("done");
    expect(last.confirmedAt).toBeTruthy();
    expect(last.submittedAt).toBeTruthy();
    expect(last.step).toBe(2);
    expect(browser.opens).toBe(1);
    expect(browser.filled).toMatchObject({ "q-first": "Riley", "q-email": "riley.chen@example.test", "q-sponsor": "No" });
    expect(browser.attached).toEqual(["Riley_Chen.pdf"]);
    expect(browser.submits).toHaveLength(1);
    expect(browser.submits[0].gateToken).toMatch(/\S{3,}/);
    expect(browser.submits[0].expectLabel).toBe("Submit application");
    const apps = local.data[APPLICATIONS_KEY] as ApplicationRecord[];
    expect(apps).toHaveLength(1);
    expect(apps[0]).toMatchObject({ status: "submitted", company: "Acme Example" });
    expect(notices.at(-1)?.title).toBe("Application sent");
    const states = last.events.map((e) => e.state);
    for (const s of ["detecting", "opening", "reading", "mapping", "filling", "verifying", "advancing", "ready_to_submit", "submitting", "done"]) expect(states).toContain(s);
  });

  it("assist mode fills everything but never presses Submit", async () => {
    const browser = new FakeBrowser(happyPages());
    const { last, notices } = await run(browser, { answers: [sponsorAnswer], settings: { mode: "assist" } });
    expect(last.state).toBe("paused");
    expect(last.pause?.reason).toBe("assist_mode");
    expect(browser.submits).toHaveLength(0);
    expect(browser.filled["q-sponsor"]).toBe("No");
    expect(notices.at(-1)?.title).toBe("Ready for you to submit");
  });

  it("assist mode: when the person submits and the confirmation loads, the run is recorded", async () => {
    const browser = new FakeBrowser(happyPages());
    const s = setup(browser, { answers: [sponsorAnswer], settings: { mode: "assist" } });
    await s.controller.start(7); await s.controller.whenIdle();
    browser.current = 3; // the person pressed Submit
    await s.controller.onPageLoaded(7, browser.page.url); await s.controller.whenIdle();
    const history = s.local.data[AUTOPILOT_RUNS_KEY] as AutopilotRun[];
    expect(history[0].state).toBe("done");
    expect(history[0].submittedAt).toBeUndefined(); // not an automatic submission
    expect((s.local.data[APPLICATIONS_KEY] as ApplicationRecord[])[0].status).toBe("submitted");
  });

  it.each(["sign_in", "create_account", "verification", "captcha"] as const)("pauses on a %s page and types nothing", async (moment) => {
    const browser = new FakeBrowser([{ url: "https://acme.wd1.myworkdayjobs.com/login", moment, fields: [field("pw", "Password", { inputType: "password" })] }]);
    const { last, notices } = await run(browser);
    expect(last.state).toBe("paused");
    expect(last.pause?.reason).toBe(moment);
    expect(browser.filled).toEqual({});
    expect(notices).toHaveLength(1);
  });

  it("resumes by itself after the person signs in (the tab navigates to the form)", async () => {
    const pages = happyPages();
    pages.splice(1, 0, { url: "https://boards.greenhouse.io/acme/login", moment: "sign_in" });
    pages[0].open = 1;
    pages[2].next = 3; pages[3].next = 4; // shift indices after the inserted sign-in page
    const browser = new FakeBrowser(pages);
    const s = setup(browser, { answers: [sponsorAnswer] });
    await s.controller.start(7); await s.controller.whenIdle();
    expect((await s.controller.status(7))?.pause?.reason).toBe("sign_in");
    browser.current = 2; // signed in; the site shows the form
    await s.controller.onPageLoaded(7, browser.page.url); await s.controller.whenIdle();
    const history = s.local.data[AUTOPILOT_RUNS_KEY] as AutopilotRun[];
    expect(history[0].state).toBe("done");
    expect(browser.submits).toHaveLength(1);
  });

  it("required sensitive question without a saved answer → sensitive_unanswered, with the question listed", async () => {
    const browser = new FakeBrowser(happyPages());
    const { last } = await run(browser);
    expect(last.pause?.reason).toBe("sensitive_unanswered");
    expect(last.pause?.questions).toEqual(["Will you now or in the future require visa sponsorship?"]);
    expect(browser.submits).toHaveLength(0);
  });

  it("required secret field (SSN) is never written", async () => {
    const browser = new FakeBrowser([{ url: "https://jobs.example.test/apply", moment: "form", submitLabel: "Submit", fields: [field("ssn", "Social Security Number")] }]);
    const { last } = await run(browser);
    expect(last.pause?.reason).toBe("sensitive_unanswered");
    expect(browser.filled).toEqual({});
  });

  it("required declaration without a standing consent → consent_needed; with the consent it is ticked", async () => {
    const page = (): FakePage[] => [{ url: "https://jobs.example.test/apply", moment: "form", submitLabel: "Submit", next: 1, fields: [
      field("decl", "I certify that the information provided is true and complete", { kind: "checkbox", inputType: "checkbox" }),
    ] }, { url: "https://jobs.example.test/done", moment: "confirmation" }];
    const a = new FakeBrowser(page());
    expect((await run(a)).last.pause?.reason).toBe("consent_needed");
    expect(a.filled).toEqual({});
    const b = new FakeBrowser(page());
    const ok = await run(b, { settings: { consents: { ...DEFAULT_AUTOPILOT_SETTINGS.consents, truthfulness: true } } });
    expect(b.filled.decl).toBe("true");
    expect(ok.last.state).toBe("done");
  });

  it("marketing opt-ins are left unticked by default", async () => {
    const browser = new FakeBrowser([{ url: "https://jobs.example.test/apply", moment: "form", submitLabel: "Submit", next: 1, fields: [
      field("mk", "Send me job alerts and join the talent community", { kind: "checkbox", inputType: "checkbox", required: false }),
    ] }, { url: "https://jobs.example.test/done", moment: "confirmation" }]);
    const { last } = await run(browser);
    expect(browser.filled).toEqual({});
    expect(last.state).toBe("done");
  });

  it("EEO with no saved answer: picks the decline option (eeoFallback decline) or pauses (eeoFallback pause)", async () => {
    const pages = (): FakePage[] => [{ url: "https://jobs.example.test/apply", moment: "form", submitLabel: "Submit", next: 1, fields: [
      field("g", "Gender", { kind: "select", inputType: "select", required: false, options: ["Male", "Female", "Decline to self-identify"] }),
    ] }, { url: "https://jobs.example.test/done", moment: "confirmation" }];
    const a = new FakeBrowser(pages());
    expect((await run(a)).last.state).toBe("done");
    expect(a.filled.g).toBe("Decline to self-identify");
    expect(a.items.find((i) => i.fieldId === "g")?.eeoDecline).toBe(true);
    const b = new FakeBrowser(pages());
    expect((await run(b, { settings: { eeoFallback: "pause" } })).last.pause?.reason).toBe("required_unanswered");
    expect(b.filled).toEqual({});
  });

  it("EEO dropdown whose options load lazily: asks the engine to decline (eeoDecline, empty value)", async () => {
    const browser = new FakeBrowser([{ url: "https://jobs.example.test/apply", moment: "form", submitLabel: "Submit", next: 1, fields: [
      field("v", "Veteran status", { kind: "combobox", inputType: "combobox", required: true, qclass: "eeo" }),
    ] }, { url: "https://jobs.example.test/done", moment: "confirmation" }]);
    const { last } = await run(browser);
    expect(browser.items).toEqual([{ fieldId: "v", value: "", eeoDecline: true }]);
    expect(last.state).toBe("done");
  });

  it("repeating sections: fills Work Experience / Education from the profile and counts the results", async () => {
    const browser = new FakeBrowser([{ url: "https://jobs.example.test/apply", moment: "form", submitLabel: "Submit", next: 1, sections: { experience: 0, education: 1 },
      fields: [field("q-email", "Email", { inputType: "email" })] }, { url: "https://jobs.example.test/done", moment: "confirmation" }]);
    const s = setup(browser);
    await s.controller.start(7); await s.controller.whenIdle();
    const last = (s.local.data[AUTOPILOT_RUNS_KEY] as AutopilotRun[])[0];
    expect(browser.entries).toEqual({ experience: 1, education: 1 }); // sample profile: one role, one school; no websites section
    expect(last.filled).toBe(1 + 2 + 2);
    expect(last.events.some((e) => /experience: 2 field\(s\) filled, 1 entry added, 1 left for you/.test(e.note))).toBe(true);
    expect(last.state).toBe("done");
  });

  it("required open question with no answer → required_unanswered", async () => {
    const browser = new FakeBrowser([{ url: "https://jobs.example.test/apply", moment: "form", submitLabel: "Submit", fields: [
      field("why", "Why do you want to work here?", { kind: "textarea", inputType: "textarea" }),
    ] }]);
    const { last } = await run(browser);
    expect(last.pause?.reason).toBe("required_unanswered");
    expect(last.pause?.questions).toEqual(["Why do you want to work here?"]);
  });

  it("a value the site does not keep is refilled once, then → validation_error", async () => {
    const browser = new FakeBrowser([{ url: "https://jobs.example.test/apply", moment: "form", submitLabel: "Submit", fields: [field("q-email", "Email", { inputType: "email" })] }]);
    browser.failFill.add("q-email");
    const { last } = await run(browser);
    expect(last.pause?.reason).toBe("validation_error");
    expect(browser.submits).toHaveLength(0);
  });

  it("required résumé upload with no résumé selected → upload_failed", async () => {
    const browser = new FakeBrowser([{ url: "https://jobs.example.test/apply", moment: "form", submitLabel: "Submit", fields: [], fileFields: [{ ...resumeField }] }]);
    const { last } = await run(browser, { withResume: false });
    expect(last.pause?.reason).toBe("upload_failed");
  });

  it("duplicate: the tracker already has this posting as sent", async () => {
    const browser = new FakeBrowser(happyPages());
    const { last } = await run(browser, { applications: [{ id: "x", url: "https://boards.greenhouse.io/acme/jobs/1001?src=x", title: "Platform Engineer", company: "Acme", status: "submitted", startedAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-01T00:00:00Z", filledCount: 3 }] });
    expect(last.pause?.reason).toBe("duplicate");
    expect(browser.opens).toBe(0);
    expect(browser.submits).toHaveLength(0);
  });

  it("daily cap: today's automatic submissions reached the limit", async () => {
    const history = Array.from({ length: 3 }, (_, i) => ({ id: `h${i}`, tabId: 1, postingKey: `other/${i}`, url: `https://other/${i}`, title: "", company: "", ats: "generic", state: "done", step: 1, filled: 1, leftForYou: 0, startedAt: "", updatedAt: "", submittedAt: new Date(NOW - (i + 1) * 3600_000).toISOString(), events: [] } satisfies AutopilotRun));
    const browser = new FakeBrowser(happyPages());
    const { last } = await run(browser, { answers: [sponsorAnswer], history, settings: { dailyCap: 3 } });
    expect(last.pause?.reason).toBe("daily_cap");
    expect(browser.submits).toHaveLength(0);
  });

  it("min gap: waits (too_soon) and then submits", async () => {
    const history: AutopilotRun[] = [{ id: "h", tabId: 1, postingKey: "other/1", url: "https://other/1", title: "", company: "", ats: "generic", state: "done", step: 1, filled: 1, leftForYou: 0, startedAt: "", updatedAt: "", submittedAt: new Date(NOW - 10_000).toISOString(), events: [] }];
    const browser = new FakeBrowser(happyPages());
    const { last, notices } = await run(browser, { answers: [sponsorAnswer], history });
    expect(last.events.some((e) => e.note.startsWith("too_soon"))).toBe(true);
    expect(last.state).toBe("done");
    expect(notices.filter((x) => x.title !== "Application sent")).toHaveLength(0); // waiting is not worth a notification
  });

  it("submit allow-list: other hosts run as assist", async () => {
    const browser = new FakeBrowser(happyPages());
    const { last } = await run(browser, { answers: [sponsorAnswer], settings: { submitAllowlist: ["myworkdayjobs.com"] } });
    expect(last.pause?.reason).toBe("assist_mode");
    expect(browser.submits).toHaveLength(0);
  });

  it("max steps: more pages than allowed → max_steps", async () => {
    const browser = new FakeBrowser(happyPages());
    const { last } = await run(browser, { answers: [sponsorAnswer], settings: { maxSteps: 1 } });
    expect(last.pause?.reason).toBe("max_steps");
  });

  it("unknown page with nothing to read → unknown_page", async () => {
    const browser = new FakeBrowser([{ url: "https://jobs.example.test/x", moment: "unknown" }]);
    expect((await run(browser)).last.pause?.reason).toBe("unknown_page");
  });

  it("no site access → paused with a clear reason", async () => {
    const browser = new FakeBrowser(happyPages());
    browser.noAccess = true;
    const { last } = await run(browser);
    expect(last.pause?.reason).toBe("unknown_page");
    expect(last.pause?.detail).toMatch(/access/);
  });

  it("a validation error after Submit is refilled once, then pauses", async () => {
    const browser = new FakeBrowser([{ url: "https://jobs.example.test/apply", moment: "form", submitLabel: "Submit", submit: "validation_error", fields: [field("q-email", "Email", { inputType: "email" })] }]);
    const { last } = await run(browser);
    expect(browser.submits).toHaveLength(2);
    expect(last.pause?.reason).toBe("validation_error");
  });

  it("blocked host: nothing automatic; a manual start only pauses", async () => {
    const browser = new FakeBrowser([{ url: "https://www.linkedin.com/jobs/view/1", moment: "form", submitLabel: "Submit", fields: [field("q-email", "Email")] }]);
    const s = setup(browser);
    await s.controller.onFormDetected(7, browser.page.url, 5);
    await s.controller.onPostingDetected(7, browser.page.url);
    await s.controller.whenIdle();
    expect(await s.controller.status(7)).toBeUndefined();
    await s.controller.start(7); await s.controller.whenIdle();
    expect((await s.controller.status(7))?.pause?.reason).toBe("blocked_host");
    expect(browser.filled).toEqual({});
  });

  it("mode off: no automation at all", async () => {
    const browser = new FakeBrowser(happyPages());
    const s = setup(browser, { settings: { mode: "off" } });
    await s.controller.onFormDetected(7, browser.page.url, 5);
    await s.controller.onPostingDetected(7, browser.page.url);
    expect(await s.controller.start(7)).toMatchObject({ ok: false });
    await s.controller.whenIdle();
    expect(await s.controller.status(7)).toBeUndefined();
    expect(browser.opens).toBe(0);
  });

  it("detection starts a run automatically on a posting (auto-open) and on a detected form", async () => {
    const browser = new FakeBrowser(happyPages());
    const s = setup(browser, { answers: [sponsorAnswer] });
    await s.controller.onPageLoaded(7, browser.page.url); // a plain page load alone starts nothing
    await s.controller.whenIdle();
    expect(s.local.data[AUTOPILOT_RUNS_KEY]).toBeUndefined();
    await s.controller.onPostingDetected(7, browser.page.url);
    await s.controller.whenIdle();
    expect((s.local.data[AUTOPILOT_RUNS_KEY] as AutopilotRun[])[0].state).toBe("done");
    const t = new FakeBrowser(happyPages()); t.current = 1;
    const f = setup(t, { answers: [sponsorAnswer] });
    await f.controller.onFormDetected(7, t.page.url, 3);
    await f.controller.whenIdle();
    expect((f.local.data[AUTOPILOT_RUNS_KEY] as AutopilotRun[])[0].state).toBe("done");
  });

  it("a duplicate run is closed when the tab moves on to another posting", async () => {
    const browser = new FakeBrowser(happyPages());
    const s = setup(browser, { applications: [{ id: "x", url: browser.page.url, title: "", company: "", status: "submitted", startedAt: "", updatedAt: "", filledCount: 1 }] });
    await s.controller.start(7); await s.controller.whenIdle();
    expect((await s.controller.status(7))?.pause?.reason).toBe("duplicate");
    await s.controller.onPageLoaded(7, browser.page.url); // same posting: stays paused
    expect((await s.controller.status(7))?.pause?.reason).toBe("duplicate");
    await s.controller.onPageLoaded(7, "https://boards.greenhouse.io/acme/jobs/2002");
    expect(await s.controller.status(7)).toBeUndefined();
  });

  it("Stop ends the run (user_stopped) and nothing more happens", async () => {
    const browser = new FakeBrowser([{ url: "https://boards.greenhouse.io/acme/login", moment: "sign_in" }]);
    const s = setup(browser);
    await s.controller.start(7); await s.controller.whenIdle();
    const stopped = await s.controller.stop(7);
    expect(stopped?.state).toBe("stopped");
    expect(stopped?.pause?.reason).toBe("user_stopped");
    expect(await s.controller.status(7)).toBeUndefined();
  });

  it("closing the tab stops its run", async () => {
    const browser = new FakeBrowser([{ url: "https://boards.greenhouse.io/acme/login", moment: "sign_in" }]);
    const s = setup(browser);
    await s.controller.start(7); await s.controller.whenIdle();
    await s.controller.onTabRemoved(7);
    expect(await s.controller.status(7)).toBeUndefined();
  });

  it("service-worker restart: a paused run is restored from session storage and resumes on the next page", async () => {
    const pages = happyPages();
    pages.splice(1, 0, { url: "https://boards.greenhouse.io/acme/login", moment: "sign_in" });
    pages[2].next = 3; pages[3].next = 4;
    const browser = new FakeBrowser(pages);
    const first = setup(browser, { answers: [sponsorAnswer] });
    await first.controller.start(7); await first.controller.whenIdle();
    // The worker dies; a new one starts with the same storage.
    const second = setup(browser, { answers: [sponsorAnswer], session: first.session, local: first.local });
    await second.controller.restore();
    expect((await second.controller.status(7))?.pause?.reason).toBe("sign_in");
    browser.current = 2;
    await second.controller.onPageLoaded(7, browser.page.url); await second.controller.whenIdle();
    expect((second.local.data[AUTOPILOT_RUNS_KEY] as AutopilotRun[])[0].state).toBe("done");
  });

  it("service-worker restart in the middle of filling: the run picks up and finishes", async () => {
    const browser = new FakeBrowser(happyPages());
    browser.current = 1;
    const session = new FakeArea();
    const run: AutopilotRun = { id: "r-mid", tabId: 7, postingKey: "boards.greenhouse.io/acme/jobs/1001", url: happyPages()[0].url, title: "Platform Engineer", company: "Acme", ats: "greenhouse", state: "filling", step: 1, filled: 0, leftForYou: 0, startedAt: "", updatedAt: new Date(NOW).toISOString(), events: [] };
    session.data[AUTOPILOT_LIVE_KEY] = { 7: { run, opened: 1, submitRetries: 0, manual: true } };
    const s = setup(browser, { answers: [sponsorAnswer], session });
    await s.controller.restore(); await s.controller.whenIdle();
    const history = s.local.data[AUTOPILOT_RUNS_KEY] as AutopilotRun[];
    expect(history[0]).toMatchObject({ id: "r-mid", state: "done" });
    expect(browser.submits).toHaveLength(1);
  });

  it("broadcasts every state change", async () => {
    const browser = new FakeBrowser(happyPages());
    const { updates } = await run(browser, { answers: [sponsorAnswer] });
    expect(updates.length).toBeGreaterThan(8);
    expect(updates.at(-1)?.state).toBe("done");
  });
});
