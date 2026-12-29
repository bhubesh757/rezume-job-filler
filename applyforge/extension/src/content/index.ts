// Content script, injected on demand (chrome.scripting + activeTab). Routes background messages to the PageEngine.
// Submitting goes only through SubmitGuard, whose token checks, duplicate check and kill switch are answered by the
// background (the approval key never leaves chrome.storage.session).
import type { ContentRequest, ContentToBackground, Reply } from "../shared/messages";
import type { ExpectedState, TokenVerifier, VerifyResult } from "../core/ApprovalService";
import { PageEngine } from "../core/PageEngine";
import { SubmitGuard } from "../core/SubmitGuard";

type Send = (msg: ContentToBackground) => Promise<unknown>;

export function remoteVerifier(send: Send): TokenVerifier {
  return {
    verify: (token: string, expected: ExpectedState) => send({ type: "af:approval.verify", token, expected }) as Promise<VerifyResult>,
    consume: (token: string, expected: ExpectedState) => send({ type: "af:approval.consume", token, expected }) as Promise<VerifyResult>,
  };
}

export function createContentHandler(engine: PageEngine, send: Send, options: { confirmTimeoutMs?: number } = {}) {
  const guard = new SubmitGuard({
    doc: engine.doc,
    adapter: () => engine.adapter(),
    snapshot: () => engine.snapshot(),
    verifier: remoteVerifier(send),
    duplicates: { isDuplicate: async (url) => Boolean(await send({ type: "af:duplicate.check", url })) },
    killSwitch: { isOn: async () => Boolean(await send({ type: "af:kill.get" })) },
    confirmTimeoutMs: options.confirmTimeoutMs,
  });
  return async (msg: ContentRequest): Promise<Reply<unknown>> => {
    try {
      switch (msg.type) {
        case "af:detect": return { ok: true, data: engine.detect() };
        case "af:analyze": return { ok: true, data: engine.analyze() };
        case "af:fill": return { ok: true, data: await engine.fill(msg.mappings, msg.files) };
        case "af:undo": return { ok: true, data: engine.undo() };
        case "af:validate": return { ok: true, data: engine.validate() };
        case "af:next": return { ok: true, data: await engine.nextStep() };
        case "af:snapshot": return { ok: true, data: engine.snapshot() };
        case "af:captcha": return { ok: true, data: engine.adapter().captchaPresent(engine.doc) };
        case "af:submit": return { ok: true, data: await guard.submit(msg.token) };
        default: return { ok: false, error: "unknown message" };
      }
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  };
}

declare global { interface Window { __applyforgeContent?: boolean } }

if (typeof chrome !== "undefined" && chrome.runtime?.onMessage && !window.__applyforgeContent) {
  window.__applyforgeContent = true;
  const send: Send = (m) => chrome.runtime.sendMessage(m);
  const handle = createContentHandler(new PageEngine(), send);
  chrome.runtime.onMessage.addListener((msg: ContentRequest, sender, sendResponse) => {
    if (sender.id !== chrome.runtime.id || typeof msg?.type !== "string" || !msg.type.startsWith("af:")) return false;
    void handle(msg).then(sendResponse);
    return true;
  });
}
