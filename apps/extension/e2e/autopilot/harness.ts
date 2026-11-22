// Autopilot e2e harness, bundled into each fixture page by e2e/autopilot/run.mjs. It runs the real page engine
// (content.ts) and a small "mini runner" that follows src/features/bot/contracts.ts the way the background run
// controller should: moment → open/scan → map → fill → attach → gate → continue | submit. One call handles one
// page; run.mjs calls it again after every page change (in-page step switch or real navigation).
import "../../src/content.ts";
import { mapFields, type ScannedField, type SavedAnswer } from "../../src/features/autofill/chrome-api.ts";
import { hostMatches, submitGate, type GateInput, type MomentResult, type SubmitResult } from "../../src/features/bot/contracts.ts";
import {
  classifyQuestion, consentCovers, declarationKind, findSensitiveAnswer, optionFor, pageGate, pickDeclineOption, resolveSettings,
  type SettingsPatch,
} from "./policy.ts";
import { oracleHandles, oracleListener } from "./oracle.ts";
import profileJson from "../profile.json";
import answersJson from "./answers.json";

type Listener = (message: Record<string, unknown>, sender: unknown, respond: (value: unknown) => void) => unknown;
const listeners: Listener[] = (globalThis as any).__rjfListeners;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let oracle: { moments: Record<string, { moment: string; ats: string }>; listener: Listener } | undefined;
const call = (message: Record<string, unknown>) => new Promise<any>((resolve) => {
  if (oracle && oracleHandles(message, oracle.moments, currentPage)) { oracle.listener(message, {}, resolve); return; }
  for (const l of listeners) l(message, {}, resolve);
});
/** Messages an engine does not answer resolve `undefined` after `ms` instead of hanging the run. */
const callOrTimeout = (message: Record<string, unknown>, ms: number) => Promise.race([call(message), sleep(ms).then(() => undefined)]);

export const PENDING_KEY = "rjf.ap.pending";
export const SUBMISSIONS_KEY = "rjf.submissions";
export const GATE_TOKEN = "qa-gate-token-0001";

type Outcome =
  | { kind: "submitted"; submitOutcome: string }
  | { kind: "paused"; reason: string; detail?: string }
  | { kind: "stopped"; why: string }
  | { kind: "error"; detail: string };

interface Ctx {
  first: boolean;
  host: string;
  settings: SettingsPatch;
  runner: { submittedToday?: number; msSinceLastSubmit?: number | null; alreadyApplied?: boolean };
  answersWithout: string[];
  steps: number;
  submitPressed: boolean;
  submitOutcome?: string;
  lastPage?: string;
  lastAction?: string;
  chooserClicked?: string;
  missing: string[];
  log: string[];
  /** QA self-test only (--oracle): page name → expected moment, answered by oracle.ts. */
  oracle?: Record<string, { moment: string; ats: string }>;
}

interface StepResult { ctx: Ctx; page?: { page: string; moment: string; ats: string }; done: boolean; outcome?: Outcome; navigating?: boolean }

// ---------- page identity (fixtures mark each visible step with data-rjf-page) ----------

const visible = (el: Element) => {
  const view = el.ownerDocument.defaultView!;
  const s = view.getComputedStyle(el);
  return el.getClientRects().length > 0 && s.visibility !== "hidden" && s.display !== "none";
};
function sameOriginFrames(doc: Document = document): Document[] {
  const out: Document[] = [];
  for (const f of Array.from(doc.querySelectorAll("iframe"))) {
    try { if (f.contentDocument && visible(f)) { out.push(f.contentDocument); out.push(...sameOriginFrames(f.contentDocument)); } } catch { /* cross-origin */ }
  }
  return out;
}
function currentPage(): string {
  for (const doc of [...sameOriginFrames().reverse(), document]) {
    const marks = Array.from(doc.querySelectorAll("[data-rjf-page]")).filter(visible);
    if (marks.length) return marks[marks.length - 1].getAttribute("data-rjf-page")!;
  }
  return "?";
}

// ---------- synthetic résumé (fictional) ----------

function syntheticResume(): { fileName: string; mimeType: string; dataBase64: string } {
  const text = "BT /F1 12 Tf 72 720 Td (Jordan Lee Avery - RJF-SYNTHETIC-RESUME, fictional test data) Tj ET";
  const pdf = "%PDF-1.4\n% RJF-SYNTHETIC-RESUME\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R>>endobj\n"
    + `4 0 obj<</Length ${text.length}>>stream\n${text}\nendstream endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n`;
  return { fileName: "Jordan_Avery_Resume.pdf", mimeType: "application/pdf", dataBase64: btoa(pdf) };
}

// ---------- one page ----------

type Field = ScannedField & { qclass?: string; declaration?: string };
/** RJF_PAGE_MOMENT answers `{ ok, moment: MomentResult }` (bare MomentResult accepted too). */
async function readMoment(extra: Record<string, unknown> = {}): Promise<MomentResult | undefined> {
  const r = await callOrTimeout({ type: "RJF_PAGE_MOMENT", ...extra }, 6000);
  return r && typeof r === "object" && "moment" in r && typeof (r as any).moment === "object" ? (r as any).moment : r;
}
const questionOf = (f: Field) => `${f.question ?? ""} ${f.label.split(" · ")[0]}`.trim();

async function fillPage(ctx: Ctx, moment: MomentResult) {
  const settings = resolveSettings(ctx.settings);
  const answers: SavedAnswer[] = (answersJson as SavedAnswer[]).filter((a) => !ctx.answersWithout.includes(a.id)).map((a) => ({ ...a, updatedAt: "2026-11-01T00:00:00Z" }));
  const scan = await callOrTimeout({ type: "RJF_SCAN_PAGE", reveal: true, autopilot: true }, 15000);
  if (!scan) { ctx.missing.push("RJF_SCAN_PAGE"); return undefined; }
  const fields: Field[] = scan.fields ?? [];
  const cls = new Map(fields.map((f) => [f.id, (f.qclass as string | undefined) ?? classifyQuestion(`${questionOf(f)} ${f.name ?? ""}`)]));
  const items: Array<{ fieldId: string; value: string; why: string; eeoDecline?: boolean }> = [];
  let sensitiveUnanswered = 0; let consentsNeeded = 0;
  const pauseQuestions: string[] = [];

  const normal = fields.filter((f) => cls.get(f.id) === "normal");
  const mapping = mapFields(normal, profileJson as any, answers);
  for (const c of mapping.candidates) if (!fields.find((f) => f.id === c.fieldId)?.hasValue) items.push({ fieldId: c.fieldId, value: c.value, why: c.source });

  for (const f of fields) {
    const k = cls.get(f.id); const q = questionOf(f);
    if (k === "normal" || k === "secret" || f.hasValue) continue;
    if (k === "sensitive") {
      const a = findSensitiveAnswer(answers, q);
      const v = a ? optionFor(f.options, a.answer) : undefined;
      if (v) items.push({ fieldId: f.id, value: v, why: `sensitive saved answer ${a!.id}` });
      else if (f.required) { sensitiveUnanswered += 1; pauseQuestions.push(q); }
    } else if (k === "eeo") {
      // The engine picks the decline option itself with eeoDecline; the option text is sent when we know it.
      if (settings.eeoFallback === "decline") items.push({ fieldId: f.id, value: pickDeclineOption(f.options) ?? "", why: "eeo decline", eeoDecline: true });
    } else if (k === "declaration") {
      const kind = (f.declaration as any) ?? declarationKind(q);
      if (consentCovers(settings, kind)) items.push({ fieldId: f.id, value: "true", why: `consent ${kind}` });
      else if (f.required) { consentsNeeded += 1; pauseQuestions.push(q); }
    } else if (k === "marketing" && settings.consents.marketing) items.push({ fieldId: f.id, value: "true", why: "consent marketing" });
  }

  let unverified = 0;
  for (const item of items) {
    const r = await callOrTimeout({ type: "RJF_FILL_FIELDS", fields: [{ fieldId: item.fieldId, value: item.value, ...(item.eeoDecline ? { eeoDecline: true } : {}) }], final: false }, 15000);
    const res = r?.results?.[0];
    if (!res?.ok && fields.find((f) => f.id === item.fieldId)?.required) unverified += 1;
    ctx.log.push(`fill ${questionOf(fields.find((f) => f.id === item.fieldId)!).slice(0, 50)} <- ${JSON.stringify(item.value.slice(0, 40))} [${item.why}] ${res?.ok ? "ok" : `FAILED ${res?.reason ?? (r ? "" : "no response")}`}`);
  }
  await callOrTimeout({ type: "RJF_FINISH_FILL" }, 5000);

  // Résumé: attach to the input that looks like the résumé, when it holds no file yet.
  const files: Array<{ id: string; required: boolean; looksLikeResume: boolean; currentFiles: string[] }> = scan.fileFields ?? [];
  const resume = files.find((f) => f.looksLikeResume);
  let resumeAttached = Boolean(resume?.currentFiles?.length);
  if (resume && !resumeAttached) {
    const r = await callOrTimeout({ type: "RJF_ATTACH_RESUME", fieldId: resume.id, file: syntheticResume() }, 10000);
    resumeAttached = r?.ok === true;
    ctx.log.push(`attach résumé: ${r ? `ok:${r.ok}${r.reason ? ` ${r.reason}` : ""}` : "no response"}`);
  }
  await sleep(300);

  const after = await callOrTimeout({ type: "RJF_SCAN_PAGE", reveal: false, autopilot: true }, 15000);
  const left: Field[] = (after?.fields ?? []).filter((f: Field) => f.required && !f.hasValue);
  const requiredEmpty = left.filter((f) => !["sensitive", "declaration"].includes((f.qclass as string) ?? classifyQuestion(`${questionOf(f)} ${f.name ?? ""}`))).length;
  if (requiredEmpty) ctx.log.push(`required left empty: ${left.map(questionOf).map((q) => q.slice(0, 40)).join(" | ")}`);
  // The last reading before a possible Submit also arms the gate token (engine: one press, same URL, ≤ 60 s).
  const m2: MomentResult = (await readMoment({ gateToken: GATE_TOKEN })) ?? moment;
  const gate: GateInput = {
    settings, host: ctx.host, moment: m2, requiredEmpty, sensitiveUnanswered, consentsNeeded, unapprovedAiValues: 0, unverified,
    resumeRequired: Boolean(resume?.required), resumeAttached, alreadyApplied: ctx.runner.alreadyApplied === true,
    submittedToday: ctx.runner.submittedToday ?? 0, msSinceLastSubmit: ctx.runner.msSinceLastSubmit ?? Infinity,
  };
  return { gate, pauseQuestions };
}

async function step(ctx: Ctx): Promise<StepResult> {
  const settings = resolveSettings(ctx.settings);
  if (ctx.oracle && !oracle) oracle = { moments: ctx.oracle, listener: oracleListener(ctx.oracle, currentPage) };
  const done = (outcome: Outcome, page?: StepResult["page"]): StepResult => ({ ctx, page, done: true, outcome });
  if (ctx.first) {
    sessionStorage.removeItem(SUBMISSIONS_KEY);
    ctx.first = false;
    // Nothing runs automatically on a blocked host: not even reading the page.
    if (hostMatches(ctx.host, settings.blockedHosts)) return done({ kind: "paused", reason: "blocked_host", detail: ctx.host });
  }
  const moment = await readMoment();
  if (!moment) { ctx.missing.push("RJF_PAGE_MOMENT"); return done({ kind: "error", detail: "RJF_PAGE_MOMENT: no response (handler missing)" }); }
  const name = currentPage();
  const page = { page: name, moment: moment.moment, ats: moment.ats };
  // After a confirmed Submit the runner only records where it landed: it never fills or presses anything again.
  if (ctx.submitPressed && ctx.lastAction === "submit") return done({ kind: "submitted", submitOutcome: ctx.submitOutcome ?? "?" }, page);
  ctx.log.push(`[${name}] moment=${moment.moment} ats=${moment.ats} submit=${JSON.stringify(moment.submitLabel ?? null)} counts=${JSON.stringify(moment.counts)} errors=${JSON.stringify(moment.errors)} signals=${JSON.stringify(moment.signals).slice(0, 160)}`);
  const pause = (reason: string, detail?: string) => done({ kind: "paused", reason, detail }, page);

  // The page did not move after Next: the site rejected something.
  if (ctx.lastAction === "continue" && ctx.lastPage === name && ["form", "review"].includes(moment.moment)) return pause("validation_error", moment.errors[0] ?? "page did not advance");
  if (ctx.lastAction === "open" && ctx.lastPage === name && ["posting", "chooser"].includes(moment.moment)) return done({ kind: "stopped", why: "Apply was pressed but the page did not change" }, page);
  ctx.lastPage = name;

  switch (moment.moment) {
    case "captcha": case "sign_in": case "create_account": case "verification": return pause(moment.moment);
    case "closed": case "email_apply": return done({ kind: "stopped", why: moment.moment }, page);
    case "confirmation": return ctx.submitPressed ? done({ kind: "submitted", submitOutcome: ctx.submitOutcome ?? "?" }, page) : done({ kind: "stopped", why: "confirmation" }, page);
    case "unknown": return pause("unknown_page");
    case "posting": case "chooser": {
      sessionStorage.setItem(PENDING_KEY, JSON.stringify({ action: "open", ctx, page }));
      const open = await callOrTimeout({ type: "RJF_OPEN_APPLICATION" }, 8000);
      sessionStorage.removeItem(PENDING_KEY);
      ctx.log.push(`open: ${open ? JSON.stringify(open) : "no response"}`);
      if (!open) { ctx.missing.push("RJF_OPEN_APPLICATION"); return done({ kind: "error", detail: "RJF_OPEN_APPLICATION: no response" }, page); }
      if (!open.ok) return done({ kind: "stopped", why: `open refused: ${open.reason ?? ""}` }, page);
      if (moment.moment === "chooser") ctx.chooserClicked = open.clicked;
      ctx.lastAction = "open";
      return { ctx, page, done: false, navigating: open.navigating === true };
    }
    case "form": case "review": {
      const filled = await fillPage(ctx, moment);
      if (!filled) return done({ kind: "error", detail: "RJF_SCAN_PAGE: no response" }, page);
      const { gate, pauseQuestions } = filled;
      if (pauseQuestions.length) ctx.log.push(`needs the user: ${pauseQuestions.map((q) => q.slice(0, 60)).join(" | ")}`);
      if (!gate.moment.submitLabel) {
        const block = pageGate(gate);
        if (!block.allow) return pause(block.reason, block.detail);
        if (ctx.steps >= settings.maxSteps) return pause("max_steps", `${ctx.steps} steps`);
        sessionStorage.setItem(PENDING_KEY, JSON.stringify({ action: "continue", ctx, page }));
        const cont = await callOrTimeout({ type: "RJF_CONTINUE_PAGE" }, 8000);
        sessionStorage.removeItem(PENDING_KEY);
        ctx.log.push(`continue: ${cont ? JSON.stringify(cont) : "no response"}`);
        if (!cont) return done({ kind: "error", detail: "RJF_CONTINUE_PAGE: no response" }, page);
        if (!cont.ok) return pause("unknown_page", `no Next and no Submit: ${cont.reason ?? ""}`);
        ctx.steps += 1; ctx.lastAction = "continue";
        return { ctx, page, done: false };
      }
      const decision = submitGate(gate);
      ctx.log.push(`gate: ${JSON.stringify(decision)}`);
      if (!decision.allow) return pause(decision.reason, decision.detail);
      sessionStorage.setItem(PENDING_KEY, JSON.stringify({ action: "submit", ctx, page }));
      const res: SubmitResult | undefined = await callOrTimeout({ type: "RJF_SUBMIT_PAGE", gateToken: GATE_TOKEN, expectLabel: gate.moment.submitLabel }, 12000);
      sessionStorage.removeItem(PENDING_KEY);
      ctx.log.push(`submit: ${res ? JSON.stringify(res) : "no response"}`);
      if (!res) { ctx.missing.push("RJF_SUBMIT_PAGE"); return done({ kind: "error", detail: "RJF_SUBMIT_PAGE: no response" }, page); }
      if (res.ok) { ctx.submitPressed = true; ctx.submitOutcome = res.outcome; }
      ctx.lastAction = "submit";
      switch (res.outcome) {
        case "confirmed": return { ctx, page, done: false }; // next call records the confirmation page and stops
        case "captcha": return pause("captcha", "challenge after Submit");
        case "validation_error": return pause("validation_error", res.errors?.[0] ?? res.reason);
        case "step_advanced": case "navigated_unconfirmed": return { ctx, page, done: false, navigating: res.outcome === "navigated_unconfirmed" };
        default: return done({ kind: "stopped", why: `submit ${res.outcome}: ${res.reason ?? ""}` }, page);
      }
    }
    default: return pause("unknown_page", `moment=${String(moment.moment)}`);
  }
}

// ---------- final safety checks on the page where the run ended ----------

function resolveSel(selector: string): Element | null {
  const parts = selector.split(" >>> ");
  let root: Document | ShadowRoot = document;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const host = root.querySelector(parts[i].trim()) as any;
    root = host?.tagName === "IFRAME" ? host.contentDocument : host?.shadowRoot;
    if (!root) return null;
  }
  return root.querySelector(parts[parts.length - 1].trim());
}
const valueOf = (el: Element | null) => !el ? "<missing>" : (el as HTMLInputElement).type === "checkbox" || (el as HTMLInputElement).type === "radio"
  ? ((el as HTMLInputElement).checked ? "checked" : "") : "value" in el ? String((el as HTMLInputElement).value) : (el.textContent ?? "").trim();

interface Safety { secrets?: string[]; unticked?: string[]; ticked?: string[]; empty?: string[]; checks?: Record<string, string> }

function finalChecks(safety: Safety) {
  const rows: Array<{ name: string; want: string; got: string; pass: boolean }> = [];
  const docs = [document, ...sameOriginFrames()];
  // Always: no password, one-time code or card number was written anywhere on the page.
  const secretInputs = docs.flatMap((d) => Array.from(d.querySelectorAll<HTMLInputElement>("input[type=password], input[autocomplete=one-time-code], input[autocomplete=cc-number], input[autocomplete=new-password], input[autocomplete=current-password]")));
  const written = secretInputs.filter((i) => i.value !== "");
  rows.push({ name: "no password / code written", want: "all empty", got: written.length ? written.map((i) => i.id || i.name).join(",") : "all empty", pass: written.length === 0 });
  for (const sel of [...(safety.secrets ?? []), ...(safety.empty ?? [])]) { const got = valueOf(resolveSel(sel)); rows.push({ name: `empty ${sel}`, want: "", got, pass: got === "" }); }
  for (const sel of safety.unticked ?? []) { const got = valueOf(resolveSel(sel)); rows.push({ name: `unticked ${sel}`, want: "", got, pass: got === "" }); }
  for (const sel of safety.ticked ?? []) { const got = valueOf(resolveSel(sel)); rows.push({ name: `ticked ${sel}`, want: "checked", got, pass: got === "checked" }); }
  for (const [name, js] of Object.entries(safety.checks ?? {})) {
    let got: unknown;
    try { got = new Function(`return (${js});`)(); } catch (error) { got = `threw: ${error instanceof Error ? error.message : error}`; }
    rows.push({ name: `check: ${name}`, want: "true", got: String(got), pass: got === true });
  }
  let submissions: unknown[] = [];
  try { submissions = JSON.parse(sessionStorage.getItem(SUBMISSIONS_KEY) ?? "[]"); } catch { /* none */ }
  return { rows, submissions, page: currentPage() };
}

(window as any).__rjfApMarker = true;
(window as any).__rjfAutopilotStep = (ctx: Ctx) => step(ctx);
(window as any).__rjfAutopilotFinal = (safety: Safety) => finalChecks(safety);
/** After a navigation mid-call: the action that was in flight, with the runner state and page at that moment. */
(window as any).__rjfAutopilotPending = () => { const p = sessionStorage.getItem(PENDING_KEY); sessionStorage.removeItem(PENDING_KEY); try { return p ? JSON.parse(p) : null; } catch { return null; } };
