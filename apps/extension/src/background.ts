import { AutopilotController, NoAccessError } from "./features/bot/runner";
import { createChromeDeps, NOTIFICATION_PREFIX } from "./features/bot/chrome-deps";
import { pickEntriesReply, pickMomentFrame, type FrameMoment } from "./features/bot/frames";
import type { MomentResult } from "./features/bot/contracts";
import { refreshRulesInBackground } from "./features/rules/refresh";

interface ChromeBackgroundApi {
  runtime: {
    onMessage: { addListener(listener: (message: Record<string, unknown>, sender: unknown, respond: (value: unknown) => void) => boolean | void): void };
  };
  tabs: {
    query(query: { active: boolean; lastFocusedWindow: boolean }): Promise<Array<{ id?: number; url?: string }>>;
    sendMessage(tabId: number, message: Record<string, unknown>): Promise<unknown>;
  };
  scripting: {
    executeScript(details: { target: { tabId: number }; files: string[] }): Promise<unknown>;
  };
  sidePanel?: {
    setPanelBehavior(behavior: { openPanelOnActionClick: boolean }): Promise<void>;
    open(options: { windowId?: number; tabId?: number }): Promise<void>;
  };
  action?: {
    onClicked: { addListener(listener: (tab: { id?: number; windowId?: number }) => void): void };
  };
}

const chromeApi = (globalThis as typeof globalThis & { chrome?: ChromeBackgroundApi }).chrome;

// Clicking the toolbar icon (or the keyboard shortcut) opens the app in Chrome's side panel,
// which splits the window: the page on the left, Rezume Job Filler on the right.
function enableSidePanelOnClick() {
  void chromeApi?.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => undefined);
}
enableSidePanelOnClick();
(chromeApi?.runtime as { onInstalled?: { addListener(listener: () => void): void } } | undefined)?.onInstalled?.addListener(enableSidePanelOnClick);
// Fallback: onClicked only fires if the behavior above did not apply; open the panel directly then.
chromeApi?.action?.onClicked.addListener((tab) => {
  if (tab.windowId !== undefined) void chromeApi.sidePanel?.open({ windowId: tab.windowId }).catch(() => undefined);
});
const FORWARDED: Record<string, string> = {
  RJF_SCAN_ACTIVE_TAB: "RJF_SCAN_PAGE",
  RJF_HIGHLIGHT_ACTIVE_TAB: "RJF_HIGHLIGHT_FIELDS",
  RJF_CLEAR_HIGHLIGHTS_ACTIVE_TAB: "RJF_CLEAR_HIGHLIGHTS",
  RJF_FILL_ACTIVE_TAB: "RJF_FILL_FIELDS",
  RJF_FINISH_FILL_ACTIVE_TAB: "RJF_FINISH_FILL",
  RJF_UNDO_ACTIVE_TAB: "RJF_UNDO_FIELDS",
  RJF_FOCUS_ACTIVE_TAB: "RJF_FOCUS_FIELD",
  RJF_CAPTURE_ACTIVE_TAB: "RJF_CAPTURE_ANSWERS",
  RJF_PAGE_TEXT_ACTIVE_TAB: "RJF_PAGE_TEXT",
  RJF_ATTACH_RESUME_ACTIVE_TAB: "RJF_ATTACH_RESUME",
  RJF_JOB_INFO_ACTIVE_TAB: "RJF_JOB_INFO",
  RJF_PAGE_STATUS_ACTIVE_TAB: "RJF_PAGE_STATUS",
  RJF_MARK_ACTIVE_TAB: "RJF_MARK_FIELDS",
  RJF_SUBMISSION_ACTIVE_TAB: "RJF_CHECK_SUBMISSION",
  RJF_CONTINUE_ACTIVE_TAB: "RJF_CONTINUE_PAGE",
  RJF_OPEN_APPLICATION_ACTIVE_TAB: "RJF_OPEN_APPLICATION",
  RJF_USER_EDITS_ACTIVE_TAB: "RJF_USER_EDITS",
  RJF_PAGE_MOMENT_ACTIVE_TAB: "RJF_PAGE_MOMENT",
  // v0.12 journey: on-page chip, keyword highlights, values the user typed.
  RJF_JUMP_CHIP_ACTIVE_TAB: "RJF_JUMP_CHIP",
  RJF_JUMP_CHIP_CLEAR_ACTIVE_TAB: "RJF_JUMP_CHIP_CLEAR",
  RJF_HIGHLIGHT_KEYWORDS_ACTIVE_TAB: "RJF_HIGHLIGHT_KEYWORDS",
  RJF_CLEAR_KEYWORDS_ACTIVE_TAB: "RJF_CLEAR_KEYWORDS",
  RJF_USER_VALUES_ACTIVE_TAB: "RJF_USER_VALUES",
};
/** Page-level actions answered by the top frame only. */
const TOP_FRAME_ONLY = new Set(["RJF_PAGE_TEXT", "RJF_JOB_INFO", "RJF_PAGE_STATUS", "RJF_CHECK_SUBMISSION", "RJF_HIGHLIGHT_KEYWORDS", "RJF_CLEAR_KEYWORDS"]);
/** Per tab: the frame whose page moment was used last; RJF_SUBMIT_PAGE goes to that frame (the one it armed). */
const momentFrame = new Map<number, number>();

type Api = ChromeBackgroundApi & {
  tabs: ChromeBackgroundApi["tabs"] & {
    sendMessage(tabId: number, message: Record<string, unknown>, options?: { frameId?: number }): Promise<unknown>;
    onUpdated?: { addListener(listener: (tabId: number, info: { status?: string; url?: string }, tab: { url?: string; active?: boolean; status?: string }) => void): void };
    onActivated?: { addListener(listener: (info: { tabId: number }) => void): void };
    onRemoved?: { addListener(listener: (tabId: number) => void): void };
    get?(tabId: number): Promise<{ id?: number; url?: string; active?: boolean; windowId?: number }>;
    update?(tabId: number, props: { active: boolean }): Promise<unknown>;
  };
  scripting: {
    executeScript(details: { target: { tabId: number; allFrames?: boolean; frameIds?: number[] }; files?: string[]; func?: () => unknown }): Promise<Array<{ frameId: number; result?: unknown }>>;
  };
  action?: ChromeBackgroundApi["action"] & {
    setBadgeText?(details: { tabId: number; text: string }): Promise<void>;
    setBadgeBackgroundColor?(details: { tabId: number; color: string }): Promise<void>;
  };
  storage?: { local?: { get(key: string): Promise<Record<string, unknown>> } };
  runtime: ChromeBackgroundApi["runtime"] & { sendMessage?(message: Record<string, unknown>): Promise<unknown> };
};
const api = chromeApi as Api | undefined;

const BLOCKED_URL = /^(chrome|chrome-extension|devtools|edge|about|view-source):|^https:\/\/chrome\.google\.com\/webstore|^https:\/\/chromewebstore\.google\.com/i;
// Field ids sent to the panel are "<frameId>|<id inside that frame>".
const SEP = "|";
const split = (id: string) => { const i = id.indexOf(SEP); return { frameId: Number(id.slice(0, i)), local: id.slice(i + 1) }; };

async function activeTab() {
  if (!api) throw new Error("Chrome extension APIs are not available.");
  const [tab] = await api.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab?.id) throw new Error("Could not access the active tab. Open a normal web page and try again.");
  if (BLOCKED_URL.test(tab.url ?? "")) throw new Error("Chrome does not allow form access on this page. Open the employer's application page instead.");
  return tab;
}

/** Injects the page engine into every frame Chrome lets us reach; returns the frame ids. */
async function inject(tabId: number): Promise<number[]> {
  let frames: number[];
  try {
    const results = await api!.scripting.executeScript({ target: { tabId, allFrames: true }, files: ["content.js"] });
    frames = [...new Set(results.map((r) => r.frameId))].sort((a, b) => a - b);
  } catch {
    try {
      await api!.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
      frames = [0];
    } catch {
      throw new NoAccessError("Chrome has not allowed Rezume Job Filler to read this page. Click Scan again and choose Allow when Chrome asks, or click the extension icon while this tab is open.");
    }
  }
  await revive(tabId, frames);
  return frames;
}

/** Drops the page engine's saved state, so the next injection installs a fresh listener. Runs in the page's isolated world. */
function forgetEngine() { delete (window as Window & { __rezumeAutofillState?: unknown }).__rezumeAutofillState; }

/**
 * After the extension is reloaded or updated, a page opened earlier still holds the old engine's state, whose
 * listener is gone ("Receiving end does not exist"). Frames that do not answer a ping get a clean engine.
 */
async function revive(tabId: number, frames: number[]) {
  const pings = await Promise.all(frames.map(async (frameId) => ({ frameId, ok: (await send(tabId, frameId, { type: "RJF_PING" }, 2000))?.ok === true })));
  const dead = pings.filter((p) => !p.ok).map((p) => p.frameId);
  if (!dead.length) return;
  try {
    await api!.scripting.executeScript({ target: { tabId, frameIds: dead }, func: forgetEngine });
    await api!.scripting.executeScript({ target: { tabId, frameIds: dead }, files: ["content.js"] });
  } catch { /* a frame went away; the caller reports frames that still do not respond */ }
}

const STALE_MESSAGE = "Rezume Job Filler was updated. Click Reload extension in the Autofill tab (or reload it in chrome://extensions), then refresh the job page.";

const withTimeout = <T,>(promise: Promise<T>, ms: number) => Promise.race([promise, new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), ms))]);
const send = (tabId: number, frameId: number, payload: Record<string, unknown>, ms = 15000) =>
  withTimeout(api!.tabs.sendMessage(tabId, payload, { frameId }).catch(() => undefined), ms) as Promise<Record<string, unknown> | undefined>;

async function routeToPage(message: Record<string, unknown>) {
  const action = FORWARDED[String(message.type)];
  if (!action) throw new Error("Unknown autofill action.");
  const tab = await activeTab();
  return routeAction(tab.id!, action, message);
}

/** Sends one page-engine action to a tab (any tab: the panel uses the active one, Autopilot its run's tab). */
async function routeAction(tabId: number, action: string, message: Record<string, unknown>): Promise<Record<string, unknown>> {
  const frames = await inject(tabId);

  if (action === "RJF_SCAN_PAGE") {
    const responses = await Promise.all(frames.map(async (frameId) => ({ frameId, response: await send(tabId, frameId, { type: action, reveal: message.reveal !== false }, 20000) })));
    const fields = responses.flatMap(({ frameId, response }) =>
      Array.isArray(response?.fields) ? (response!.fields as Array<Record<string, unknown>>).map((f) => ({ ...f, id: `${frameId}${SEP}${String(f.id)}` })) : []);
    const fileFields = responses.flatMap(({ frameId, response }) =>
      Array.isArray(response?.fileFields) ? (response!.fileFields as Array<Record<string, unknown>>).map((f) => ({ ...f, id: `${frameId}${SEP}${String(f.id)}` })) : []);
    const top = responses.find((r) => r.frameId === 0)?.response;
    if (!top && !fields.length && !fileFields.length) throw new Error("The page did not respond. Refresh it and scan again.");
    return { ok: true, fields, fileFields, pageTitle: typeof top?.pageTitle === "string" ? top.pageTitle : "", frames: frames.length };
  }

  if (action === "RJF_ATTACH_RESUME") {
    // The résumé bytes go only to the frame that owns the chosen upload field; nothing is logged.
    const { frameId, local } = split(String(message.fieldId));
    if (!Number.isInteger(frameId) || !frames.includes(frameId)) return { ok: false, manual: true, reason: "That upload field is no longer on the page. Rescan, or attach the file yourself." };
    const result = await send(tabId, frameId, { type: action, fieldId: local, file: message.file }, 20000);
    return result ?? { ok: false, manual: true, reason: "The page did not respond. Attach the file yourself." };
  }

  // Messages that carry field ids are split by frame.
  const byFrame = new Map<number, Array<Record<string, unknown>>>();
  for (const field of Array.isArray(message.fields) ? message.fields as Array<Record<string, unknown>> : []) {
    const { frameId, local } = split(String(field.fieldId));
    byFrame.set(frameId, [...(byFrame.get(frameId) ?? []), { ...field, fieldId: local }]);
  }
  const prefix = (frameId: number, list: unknown) =>
    Array.isArray(list) ? (list as Array<Record<string, unknown>>).map((r) => ({ ...r, fieldId: `${frameId}${SEP}${String(r.fieldId)}` })) : [];

  if (action === "RJF_PAGE_MOMENT") {
    // Every frame answers; the one showing the form (or a CAPTCHA anywhere) speaks for the page. A gate token is
    // armed only in that frame, and RJF_SUBMIT_PAGE later goes to the same frame.
    const replies = await Promise.all(frames.map(async (frameId) => ({ frameId, r: await send(tabId, frameId, { type: action }, 8000) })));
    const moments: FrameMoment[] = replies.flatMap(({ frameId, r }) => {
      const m = r?.moment as MomentResult | undefined;
      return m && typeof m.moment === "string" && m.counts && Array.isArray(m.errors) ? [{ frameId, moment: m, scannedByParent: r?.scannedByParent === true }] : [];
    });
    const chosen = pickMomentFrame(moments);
    if (!chosen) return { ok: false, error: "The page could not be read." };
    momentFrame.set(tabId, chosen.frameId);
    const token = typeof message.gateToken === "string" ? message.gateToken : "";
    const reply = token ? await send(tabId, chosen.frameId, { type: action, gateToken: token }, 8000) : replies.find((x) => x.frameId === chosen.frameId)?.r;
    const moment = (reply?.moment as MomentResult | undefined) ?? chosen.moment;
    return { ok: true, moment, frameId: chosen.frameId, frame: chosen.frameId === 0 ? "top" : "child", url: reply?.url };
  }
  if (action === "RJF_SUBMIT_PAGE") {
    const frameId = momentFrame.get(tabId) ?? 0;
    const { type: _t, ...rest } = message;
    return (await send(tabId, frames.includes(frameId) ? frameId : 0, { ...rest, type: action }, 45000)) ?? { ok: false, outcome: "no_change", reason: "The page did not answer." };
  }
  if (action === "RJF_FILL_ENTRIES") {
    // Sent to every frame; only the frame holding that section fills it.
    const replies = await Promise.all(frames.map((frameId) => send(tabId, frameId, { type: action, section: message.section, entries: message.entries }, 90000)));
    return { ...pickEntriesReply(replies as Array<Record<string, unknown> | undefined>) } as Record<string, unknown>;
  }
  if (action === "RJF_OPEN_APPLICATION" || action === "RJF_CONTINUE_PAGE") {
    // The frame whose page moment was read last (an embedded board may hold the posting or the form), else the
    // top frame. The page engine decides: one Apply / one Next control, never one that sends the application.
    const remembered = momentFrame.get(tabId);
    const frameId = remembered !== undefined && frames.includes(remembered) ? remembered : 0;
    const reply = (await send(tabId, frameId, { type: action })) ?? (frameId !== 0 ? await send(tabId, 0, { type: action }) : undefined);
    return reply ?? { ok: false, reason: action === "RJF_CONTINUE_PAGE" ? "The page did not respond. Click Next yourself." : "The page did not respond. Press Apply yourself." };
  }
  if (TOP_FRAME_ONLY.has(action)) {
    const { type: _panelType, ...rest } = message;
    return (await send(tabId, 0, { ...rest, type: action })) ?? { ok: false, error: "The page could not be read." };
  }
  if (action === "RJF_FOCUS_FIELD") {
    const { frameId, local } = split(String(message.fieldId));
    return (await send(tabId, frameId, { type: action, fieldId: local })) ?? { ok: false };
  }
  if (action === "RJF_JUMP_CHIP") {
    // One chip per page: clear it in the other frames, then pin it in the frame that owns the field.
    const { frameId, local } = split(String(message.fieldId));
    if (!Number.isInteger(frameId) || !frames.includes(frameId)) return { ok: false, reason: "That field is no longer on the page." };
    await Promise.all(frames.filter((f) => f !== frameId).map((f) => send(tabId, f, { type: "RJF_JUMP_CHIP_CLEAR" }, 3000)));
    return (await send(tabId, frameId, { type: action, fieldId: local, label: message.label, remaining: message.remaining })) ?? { ok: false, reason: "The page did not respond." };
  }
  if (action === "RJF_FILL_FIELDS" || action === "RJF_HIGHLIGHT_FIELDS" || action === "RJF_MARK_FIELDS") {
    const targets = action === "RJF_FILL_FIELDS" ? [...byFrame.keys()] : frames;
    const out = await Promise.all(targets.map(async (frameId) => ({ frameId, r: await send(tabId, frameId, { type: action, fields: byFrame.get(frameId) ?? [], final: message.final }, 60000) })));
    return {
      ok: true,
      results: out.flatMap(({ frameId, r }) => prefix(frameId, r?.results)),
      undoAvailable: out.reduce((n, { r }) => n + (typeof r?.undoAvailable === "number" ? r.undoAvailable : 0), 0),
      nextRequiredLabel: out.map(({ r }) => r?.nextRequiredLabel).find((v) => typeof v === "string" && v),
    };
  }
  // Broadcast actions: clear highlights, finish, undo, capture, user edits.
  const out = await Promise.all(frames.map(async (frameId) => ({ frameId, r: await send(tabId, frameId, { type: action }) })));
  return {
    ok: true,
    results: out.flatMap(({ frameId, r }) => prefix(frameId, r?.results)),
    answers: out.flatMap(({ frameId, r }) => prefix(frameId, r?.answers)),
    edits: out.flatMap(({ frameId, r }) => prefix(frameId, r?.edits)),
    values: out.flatMap(({ frameId, r }) => prefix(frameId, r?.values)),
    undoAvailable: out.reduce((n, { r }) => n + (typeof r?.undoAvailable === "number" ? r.undoAvailable : 0), 0),
    nextRequiredLabel: out.map(({ r }) => r?.nextRequiredLabel).find((v) => typeof v === "string" && v),
  };
}

// Remote rules (data only): refreshed at most every 6 hours whenever the worker starts; bundled rules otherwise.
refreshRulesInBackground();

const BUILD = typeof __RJF_BUILD__ === "string" ? __RJF_BUILD__ : "dev";

// ---------- Autopilot: one run per tab, driven from here so it works with the side panel closed ----------

const bot = api ? new AutopilotController(createChromeDeps((tabId, action, message) => routeAction(tabId, action, { ...(message ?? {}), type: action }))) : undefined;
void bot?.restore();

async function targetTab(message: Record<string, unknown>): Promise<number> {
  if (typeof message.tabId === "number") return message.tabId;
  const [tab] = await api!.tabs.query({ active: true, lastFocusedWindow: true });
  if (tab?.id === undefined) throw new Error("No active tab.");
  return tab.id;
}

const AUTOPILOT_MESSAGES = new Set(["RJF_AUTOPILOT_START", "RJF_AUTOPILOT_STOP", "RJF_AUTOPILOT_RESUME", "RJF_AUTOPILOT_STATUS", "RJF_SUBMIT_ACTIVE_TAB"]);

async function handleAutopilot(type: string, message: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (!bot) return { ok: false, error: "Chrome extension APIs are not available." };
  const tabId = await targetTab(message);
  if (type === "RJF_AUTOPILOT_START") {
    const tab = await api!.tabs.get?.(tabId).catch(() => undefined);
    if (tab?.url && BLOCKED_URL.test(tab.url)) return { ok: false, error: "Chrome does not allow form access on this page." };
    return { tabId, ...(await bot.start(tabId, true)) };
  }
  if (type === "RJF_AUTOPILOT_STOP") return { ok: true, tabId, run: await bot.stop(tabId) };
  // The panel's "Submit" goes through the same run and the same gate; it never presses Submit directly.
  if (type === "RJF_AUTOPILOT_RESUME" || type === "RJF_SUBMIT_ACTIVE_TAB") {
    const run = (await bot.status(tabId)) ? await bot.resume(tabId) : undefined;
    return run ? { ok: true, tabId, run } : { ok: false, tabId, error: "No Autopilot run on this tab. Start one first." };
  }
  return { ok: true, tabId, run: await bot.status(tabId) };
}

api?.runtime.onMessage.addListener((message, sender, respond) => {
  const type = String(message.type);
  if (AUTOPILOT_MESSAGES.has(type)) {
    void handleAutopilot(type, message).then(respond, (error: unknown) => respond({ ok: false, error: error instanceof Error ? error.message : "Autopilot is unavailable." }));
    return true;
  }
  // "Stop" on the page's status pill: also ends an Autopilot run on that tab (the panel hears it for manual fills).
  if (type === "RJF_STOP_REQUESTED") {
    const tabId = (sender as { tab?: { id?: number } } | undefined)?.tab?.id;
    if (tabId !== undefined) void bot?.status(tabId).then((run) => (run ? bot.stop(tabId) : undefined));
    return false;
  }
  // The panel checks it is talking to the background from the same build (a stale worker keeps old code).
  if (type === "RJF_PING_BACKGROUND") { respond({ ok: true, build: BUILD }); return false; }
  // The panel asks for a fresh form check on the active tab (e.g. after pressing Apply opened the form in-page).
  if (type === "RJF_DETECT_ACTIVE_TAB") {
    void api?.tabs.query({ active: true, lastFocusedWindow: true }).then(([tab]) => (tab?.id !== undefined ? detect(tab.id, tab.url, true) : undefined)).finally(() => respond({ ok: true }));
    return true;
  }
  if (!Object.hasOwn(FORWARDED, type)) {
    // A newer panel asking an older background: answer instead of leaving Chrome's "Receiving end does not exist".
    if (/^RJF_[A-Z_]+_ACTIVE_TAB$/.test(type)) { respond({ ok: false, stale: true, error: STALE_MESSAGE }); return false; }
    return false;
  }
  void routeToPage(message)
    .then(respond)
    .catch((error: unknown) => respond({ ok: false, error: error instanceof Error ? error.message : "The page could not be reached." }));
  return true;
});

// ---------- opt-in application-form detection (local only) ----------

/** Runs in the page. Counts likely application questions; reads no values and sends nothing anywhere. */
function detectApplicationForm() {
  const visible = (el: Element) => { const s = getComputedStyle(el); return s.display !== "none" && s.visibility !== "hidden" && el.getClientRects().length > 0; };
  const controls = Array.from(document.querySelectorAll("input, select, textarea")).filter((el) => {
    const type = (el as HTMLInputElement).type?.toLowerCase();
    return !["hidden", "submit", "button", "reset", "image", "search"].includes(type) && visible(el);
  });
  const text = (document.title + " " + (document.body?.innerText ?? "").slice(0, 20000)).toLowerCase();
  const signals = /apply|application|resume|curriculum vitae|\bcv\b|cover letter|candidate/.test(text);
  const contact = controls.some((el) => /e-?mail|first.?name|last.?name|full.?name|phone/i.test(`${el.getAttribute("name")} ${el.id} ${el.getAttribute("autocomplete")} ${el.getAttribute("aria-label")} ${el.getAttribute("placeholder")}`));
  // A job posting (no form yet): job-description words and one visible "Apply" control. Top frame only.
  const applyControl = window === window.top && Array.from(document.querySelectorAll("a, button, [role=button]"))
    .some((el) => visible(el) && /^\s*apply( now| for this (job|role|position))?\s*$/i.test((el as HTMLElement).innerText ?? ""));
  const posting = Boolean(applyControl) && /responsibilit|qualification|requirements|what you('|’)ll do|about the role/.test(text);
  return { count: controls.length, isApplication: signals && contact && controls.length >= 3, posting };
}

async function detect(tabId: number, url?: string, active?: boolean) {
  if (!api?.action?.setBadgeText || (url && BLOCKED_URL.test(url))) return;
  try {
    const settings = (await api.storage?.local?.get("rezume.autofill.settings.v1"))?.["rezume.autofill.settings.v1"] as { autoDetect?: boolean } | undefined;
    if (settings?.autoDetect === false) { await api.action.setBadgeText({ tabId, text: "" }); return; }
    const results = await api.scripting.executeScript({ target: { tabId, allFrames: true }, func: detectApplicationForm });
    const found = results.map((r) => r.result as { count: number; isApplication: boolean; posting?: boolean } | undefined).filter((r) => r?.isApplication);
    const posting = !found.length && results.some((r) => (r.result as { posting?: boolean } | undefined)?.posting === true);
    const count = found.reduce((n, r) => n + (r?.count ?? 0), 0);
    await api.action.setBadgeText({ tabId, text: found.length ? String(Math.min(count, 99)) : "" });
    if (found.length) await api.action.setBadgeBackgroundColor?.({ tabId, color: "#176b57" });
    const isActive = active === true;
    await api.runtime.sendMessage?.({ type: "RJF_FORM_DETECTED", tabId, active: isActive, url: url ?? "", count: found.length ? count : 0 }).catch(() => undefined);
    if (found.length || posting) {
      const pageUrl = url || (await api.tabs.get?.(tabId).catch(() => undefined))?.url || "";
      void (found.length ? bot?.onFormDetected(tabId, pageUrl, count) : bot?.onPostingDetected(tabId, pageUrl));
    }
  } catch {
    // No site access yet (the user has not allowed it) or a restricted page: stay silent.
  }
}

api?.tabs.onUpdated?.addListener((tabId, info, tab) => {
  if (info.status === "complete") void detect(tabId, tab.url, tab.active);
  // A finished load, or a single-page app changing its URL, may move (or resume) an Autopilot run.
  if ((info.status === "complete" || (info.url && tab.status === "complete")) && tab.url && !BLOCKED_URL.test(tab.url)) void bot?.onPageLoaded(tabId, tab.url);
});
api?.tabs.onActivated?.addListener(({ tabId }) => { void detect(tabId, undefined, true); });
api?.tabs.onRemoved?.addListener((tabId) => { momentFrame.delete(tabId); void bot?.onTabRemoved(tabId); });

// Clicking an Autopilot notification brings its tab to the front.
(globalThis as typeof globalThis & { chrome?: typeof chrome }).chrome?.notifications?.onClicked?.addListener((id) => {
  if (!id.startsWith(NOTIFICATION_PREFIX)) return;
  const tabId = Number(id.slice(NOTIFICATION_PREFIX.length).split("-")[0]);
  if (!Number.isInteger(tabId)) return;
  void chrome.tabs.update(tabId, { active: true }).then((tab) => (tab?.windowId !== undefined ? chrome.windows.update(tab.windowId, { focused: true }) : undefined)).catch(() => undefined);
  chrome.notifications.clear(id);
});
