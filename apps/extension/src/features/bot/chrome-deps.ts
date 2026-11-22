// The real (chrome.*) side of the Autopilot run controller, used only by the background service worker.
// Page actions go through the background's frame-aware router (`call`), exactly like the panel's messages.
import type { ResumeProfile } from "@rezume/contracts";
import { loadAnswers, loadSettings } from "../autofill/answers";
import { requestDraft } from "../autofill/ai";
import { loadApplications, saveApplications } from "../application/tracker";
import { isAttachable } from "../library/library";
import { loadLibrary } from "../library/persist";
import type { ResumeVersion } from "../library/types";
import { loadProfile } from "../resume/storage";
import type { AutopilotRun, MomentResult, SubmitResult } from "./contracts";
import type { BotField } from "./classify";
import { NoAccessError, type BotDeps, type EntriesResult, type FillOutcome, type Notice, type PagePort, type ScanResult, type StorageArea } from "./runner";
import { loadAutopilotSettings } from "./store";
import { scannedFileFields } from "../autofill/chrome-api";

/** Routes one page-engine message to a tab (frames, ids and injection handled by the background). */
export type PageCall = (tabId: number, action: string, message?: Record<string, unknown>) => Promise<Record<string, unknown> | undefined>;

export const NOTIFICATION_PREFIX = "rjf-autopilot-";
const ICON = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAYAAABXAvmHAAAA1UlEQVR42u2aSw6AIAxEuYVH8xDef607YyKg2OkPZxLWfW8hRUopL7Ns6265ijTWwDChaOBDItHhuxJZ4JsSqQWywd8kKEABgUBW+FOCAsB1TTqBWtII9BJe4CkUiAzvKoCAdxNAwbsIIOHNBd5EXUBSDA0/LCApqgE/JCAprgUPE+hBaMJDBWow2vCQb6AFpbHjwHehHpgF/Oc+IE2IP7II8OJO7A0POUp4wsPOQukFpJ06zLWKNbzKcdoSfo6bOd5OU4ACnFJyVvyraf38jz2yPbc5ACCH1jyNv0FHAAAAAElFTkSuQmCC";

const str = (v: unknown) => (typeof v === "string" ? v : undefined);

function isMoment(v: unknown): v is MomentResult {
  const m = v as MomentResult | undefined;
  return Boolean(m) && typeof m!.moment === "string" && Boolean(m!.counts) && Array.isArray(m!.errors);
}

/** Wraps the router so a refused injection becomes NoAccessError and other failures become `undefined`. */
function guarded(call: PageCall): PageCall {
  return async (tabId, action, message) => {
    try { return await call(tabId, action, message); }
    catch (error) {
      if (error instanceof NoAccessError) throw error;
      return undefined;
    }
  };
}

export function createPagePort(rawCall: PageCall): PagePort {
  const call = guarded(rawCall);
  const scan = async (tabId: number, reveal = false): Promise<ScanResult | undefined> => {
    const r = await call(tabId, "RJF_SCAN_PAGE", { reveal });
    if (!r || r.ok === false || !Array.isArray(r.fields)) return undefined;
    return { fields: r.fields as BotField[], fileFields: scannedFileFields(r), pageTitle: str(r.pageTitle) };
  };
  return {
    async tab(tabId) {
      try { const t = await chrome.tabs.get(tabId); return t?.url ? { url: t.url, title: t.title, active: t.active } : undefined; }
      catch { return undefined; }
    },
    async moment(tabId, extra) {
      const r = await call(tabId, "RJF_PAGE_MOMENT", extra ?? {});
      const m = r && isMoment(r.moment) ? r.moment : isMoment(r) ? r : undefined;
      if (m) return m;
      // An engine without page moments: tell a confirmation or a page with questions apart, nothing more.
      const sub = await call(tabId, "RJF_CHECK_SUBMISSION");
      if (sub?.confirmed === true) return { moment: "confirmation", ats: "generic", confidence: "low", signals: ["confirmation text"], counts: { inputs: 0, required: 0, requiredEmpty: 0, buttons: 0 }, errors: [] };
      const s = await scan(tabId, false);
      if (!s) return undefined;
      const required = s.fields.filter((f) => f.required);
      return { moment: s.fields.length ? "form" : "unknown", ats: "generic", confidence: "low", signals: ["fallback: no page-moment support"],
        counts: { inputs: s.fields.length, required: required.length, requiredEmpty: required.filter((f) => !f.hasValue).length, buttons: 0 }, errors: [] };
    },
    scan,
    async fill(tabId, items) {
      const r = await call(tabId, "RJF_FILL_FIELDS", { fields: items, final: false });
      return Array.isArray(r?.results) ? (r!.results as FillOutcome[]) : items.map((i) => ({ fieldId: i.fieldId, ok: false, reason: "The page did not respond." }));
    },
    async finish(tabId) { await call(tabId, "RJF_FINISH_FILL"); },
    async fillEntries(tabId, section, entries) {
      const r = await call(tabId, "RJF_FILL_ENTRIES", { section, entries });
      return { ok: r?.ok === true, added: typeof r?.added === "number" ? r.added : 0, results: Array.isArray(r?.results) ? r!.results as EntriesResult["results"] : [], reason: str(r?.reason) };
    },
    async attach(tabId, fieldId, file) {
      const r = await call(tabId, "RJF_ATTACH_RESUME", { fieldId, file });
      return r?.ok === true ? { ok: true, attachedName: str(r.attachedName) } : { ok: false, manual: true, reason: str(r?.reason) ?? str(r?.error) ?? "The page did not confirm the file." };
    },
    async continuePage(tabId) {
      const r = await call(tabId, "RJF_CONTINUE_PAGE");
      return r?.ok === true ? { ok: true, clicked: str(r.clicked) } : { ok: false, reason: str(r?.reason) ?? str(r?.error) };
    },
    async openApplication(tabId) {
      const r = await call(tabId, "RJF_OPEN_APPLICATION");
      return r?.ok === true ? { ok: true, clicked: str(r.clicked), navigating: r.navigating === true } : { ok: false, alreadyOpen: r?.alreadyOpen === true, reason: str(r?.reason) ?? str(r?.error) };
    },
    async submit(tabId, request) {
      const r = await call(tabId, "RJF_SUBMIT_PAGE", { gateToken: request.gateToken, ...(request.expectLabel ? { expectLabel: request.expectLabel } : {}) });
      if (r && typeof r.outcome === "string") return r as unknown as SubmitResult;
      return { ok: false, outcome: "refused", reason: str(r?.reason) ?? "This page engine can't submit yet. Press Submit yourself." };
    },
    async jobInfo(tabId) {
      const r = await call(tabId, "RJF_JOB_INFO");
      const job = r?.job as Record<string, unknown> | undefined;
      return job ? { title: str(job.title), company: str(job.company), url: str(job.url), description: str(job.description) } : undefined;
    },
    async status(tabId, payload) { await call(tabId, "RJF_PAGE_STATUS", payload); },
  };
}

/** The résumé Autopilot attaches: the one chosen for autofill, else the only attachable one. Drafts never. */
export function pickResume(versions: ResumeVersion[], selectedId?: string): ResumeVersion | undefined {
  const selected = versions.find((v) => v.id === selectedId);
  if (selected && isAttachable(selected)) return selected;
  const attachable = versions.filter(isAttachable);
  return attachable.length === 1 ? attachable[0] : undefined;
}

export function createChromeDeps(call: PageCall): BotDeps {
  const session: StorageArea = chrome.storage.session ?? chrome.storage.local;
  return {
    page: createPagePort(call),
    data: {
      settings: loadAutopilotSettings,
      autofill: async () => { const s = await loadSettings(); return { autoDetect: s.autoDetect, autoOpenApply: s.autoOpenApply, useAi: s.useAi }; },
      profile: loadProfile,
      answers: loadAnswers,
      resume: async () => { const lib = await loadLibrary(); return pickResume(lib.versions, lib.selectedForAutofillId); },
      applications: loadApplications,
      saveApplications,
    },
    session,
    local: chrome.storage.local,
    now: () => Date.now(),
    id: () => crypto.randomUUID(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    notify: (notice: Notice) => {
      try {
        chrome.notifications?.create(`${NOTIFICATION_PREFIX}${notice.tabId}-${Date.now()}`, { type: "basic", iconUrl: ICON, title: notice.title.slice(0, 80), message: notice.message.slice(0, 240), priority: 1 }, () => void chrome.runtime.lastError);
      } catch { /* notifications are optional */ }
    },
    broadcast: (run: AutopilotRun) => {
      void chrome.tabs.get(run.tabId).then((t) => t.active === true, () => false)
        .then((active) => chrome.runtime.sendMessage({ type: "RJF_AUTOPILOT_UPDATE", run, active }))
        .catch(() => undefined); // no panel open
    },
    ai: {
      async answer(field: BotField, profile: ResumeProfile, jobText: string) {
        if (field.options?.length || !["text", "textarea"].includes(field.kind ?? "text")) return undefined; // choices are never drafted
        const result = await requestDraft({ question: (field.question || field.label).slice(0, 300), profile, jobDescription: jobText, maxLength: field.maxLength });
        return result.answer && !result.warnings.length ? result.answer : undefined;
      },
    },
  };
}
