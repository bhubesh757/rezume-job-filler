// Rezume Job Filler — page engine (content script).
// Injected only when the user scans, fills or undoes from the side panel (or Autopilot runs). It presses a submit
// control only for RJF_SUBMIT_PAGE, with a token armed by RJF_PAGE_MOMENT and its own re-checks (see submitPage);
// no other path clicks submit-like buttons. It presses Next/Continue only when asked (RJF_CONTINUE_PAGE), presses a job
// posting's Apply control only to OPEN the form when the user turned that on (RJF_OPEN_APPLICATION), and never
// sends page values anywhere except back to the panel.
// Bundled on its own as content.js (a classic script): import only modules no other entry imports.
// The page engine itself lives in ./engine/* (core, dom, scan, write, files, fill, overlay, page, entries); this file only
// routes messages. Every engine module is imported only from here, so content.js stays one self-contained chunk.
import type { ContinueResult, OpenApplicationResult } from "./features/autofill/contracts";
import type { SubmitResult } from "./features/bot/contracts";
import type { EntryValues, RepeaterSection } from "./engine/repeaters";
import { chromeApi, BUILD, state, squash } from "./engine/core";
import { scannedByParent } from "./engine/dom";
import { fillEntries } from "./engine/entries";
import { scanFiles, attachResume, type AttachFile } from "./engine/files";
import { fill, finishFill, undo, userEdits, capture, type FillItem } from "./engine/fill";
import { focusField, clearHighlights, highlight, showStatus, hideStatus, markFields, clearMarks } from "./engine/overlay";
import { continuePage, openApplication, jobInfo, watchSubmission, submissionState, armSubmit, pageMoment, submitPage } from "./engine/page";
import { scan, revealWholePage } from "./engine/scan";

// ---------- messaging ----------

if (!state.installed && chromeApi?.runtime?.onMessage) {
  state.installed = true;
  chromeApi.runtime.onMessage.addListener((message, _sender, respond) => {
    const type = String(message.type);
    if (type === "RJF_PING") { respond({ ok: true, build: BUILD }); return false; }
    if (type === "RJF_SCAN_PAGE") {
      if (scannedByParent()) { respond({ ok: true, fields: [], fileFields: [], pageTitle: document.title.slice(0, 120) }); return false; }
      void (window === window.top && message.reveal !== false ? revealWholePage() : Promise.resolve())
        .catch(() => undefined)
        .then(() => { const fields = scan(); respond({ ok: true, fields, fileFields: scanFiles(), pageTitle: document.title.slice(0, 120) }); });
      return true;
    }
    if (type === "RJF_HIGHLIGHT_FIELDS") {
      highlight(Array.isArray(message.fields) ? message.fields as Array<{ fieldId: string; confidence: number; selected: boolean }> : []);
      respond({ ok: true });
      return false;
    }
    if (type === "RJF_CLEAR_HIGHLIGHTS") { clearHighlights(); clearMarks(); respond({ ok: true }); return false; }
    if (type === "RJF_FILL_FIELDS") {
      const fields = Array.isArray(message.fields) ? message.fields as FillItem[] : [];
      void fill(fields, message.final !== false).then((response) => respond({ ok: true, ...response }), () => respond({ ok: false, error: "Filling stopped unexpectedly." }));
      return true;
    }
    if (type === "RJF_FINISH_FILL") { respond({ ok: true, ...finishFill() }); return false; }
    if (type === "RJF_FOCUS_FIELD") { respond({ ok: focusField(String(message.fieldId ?? "")) }); return false; }
    if (type === "RJF_ATTACH_RESUME") {
      // Only after the user clicks "Attach" in the panel. The file content is never logged or sent elsewhere.
      void attachResume(String(message.fieldId ?? ""), message.file as AttachFile)
        .then(respond, () => respond({ ok: false, manual: true, reason: "Attaching stopped unexpectedly. Attach the file yourself." }));
      return true;
    }
    if (type === "RJF_UNDO_FIELDS") { clearMarks(); void undo().then((results) => respond({ ok: true, results })); return true; }
    if (type === "RJF_USER_EDITS") { respond({ ok: true, edits: userEdits() }); return false; }
    if (type === "RJF_CONTINUE_PAGE") {
      let result: ContinueResult;
      try { result = !scannedByParent() ? continuePage() : { ok: false, reason: "This frame is part of its parent page; the parent moves to the next step." }; }
      catch { result = { ok: false, reason: "Could not move to the next page. Click Next yourself." }; }
      respond(result);
      return false;
    }
    if (type === "RJF_OPEN_APPLICATION") {
      let result: OpenApplicationResult;
      try { result = !scannedByParent() ? openApplication() : { ok: false, reason: "This frame is part of its parent page; the parent opens the application." }; }
      catch { result = { ok: false, reason: "Could not open the application. Press Apply yourself." }; }
      respond(result);
      return false;
    }
    if (type === "RJF_PAGE_MOMENT") {
      try {
        const response = pageMoment();
        const token = typeof message.gateToken === "string" ? message.gateToken.trim() : "";
        if (token && !response.scannedByParent) armSubmit(token);
        respond(response);
      } catch { respond({ ok: false, moment: { moment: "unknown", ats: "generic", confidence: "low", signals: ["could not read the page"], counts: { inputs: 0, required: 0, requiredEmpty: 0, buttons: 0 }, errors: [] } }); }
      return false;
    }
    if (type === "RJF_SUBMIT_PAGE") {
      // The only message that presses a submit control, and only after its own checks (see submitPage).
      void submitPage(message).then(respond, () => respond({ ok: false, outcome: "refused", reason: "Submitting stopped unexpectedly. Check the page." } satisfies SubmitResult));
      return true;
    }
    if (type === "RJF_FILL_ENTRIES") {
      const section = String(message.section ?? "") as RepeaterSection;
      const entries = Array.isArray(message.entries) ? (message.entries as unknown[]).filter((e): e is EntryValues => Boolean(e) && typeof e === "object") : [];
      void fillEntries(section, entries).then(respond, () => respond({ ok: false, added: 0, results: [], reason: "Filling the section stopped unexpectedly." }));
      return true;
    }
    if (type === "RJF_CAPTURE_ANSWERS") { respond({ ok: true, answers: capture() }); return false; }
    if (type === "RJF_JOB_INFO") { respond(window === window.top ? { ok: true, job: jobInfo() } : { ok: true }); return false; }
    if (type === "RJF_PAGE_STATUS") {
      if (message.hide) hideStatus();
      else showStatus(String(message.text ?? "").slice(0, 120), { done: Number(message.done) || 0, total: Number(message.total) || 0, stoppable: message.stoppable === true, tone: message.tone as "work" | "you" | "ok" | undefined });
      respond({ ok: true });
      return false;
    }
    if (type === "RJF_MARK_FIELDS") {
      markFields((Array.isArray(message.fields) ? message.fields as Array<{ fieldId: string; kind: "filled" | "needs" }> : []).filter((f) => f.kind === "filled" || f.kind === "needs"));
      respond({ ok: true });
      return false;
    }
    if (type === "RJF_CHECK_SUBMISSION") { watchSubmission(); respond({ ok: true, ...submissionState() }); return false; }
    if (type === "RJF_PAGE_TEXT") {
      // Only requested after the user clicks "Draft with AI": visible page text as job context.
      const text = window === window.top ? squash(document.body?.innerText ?? "").slice(0, 4000) : "";
      respond({ ok: true, text });
      return false;
    }
    return false;
  });
}
