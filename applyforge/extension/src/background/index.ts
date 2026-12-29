// Background service worker: wires services, routes messages, opens the side panel on the toolbar click, health badge.
import { ApiClient } from "../core/ApiClient";
import { ApprovalService, sessionKeyProvider } from "../core/ApprovalService";
import { ApplicationTracker } from "../core/ApplicationTracker";
import { DuplicateApplicationDetector } from "../core/DuplicateApplicationDetector";
import { WebCryptoHmacSigner } from "../core/crypto";
import { ChromeStore } from "../core/storage";
import type { ContentToBackground, PanelRequest } from "../shared/messages";
import { BackgroundRouter } from "./router";
import { HealthMonitor, chromeBadge } from "./health";
import { openPanelOnClick } from "./panelAccess";
import { LearnedAnswers } from "../core/LearnedAnswers";
import { SettingsStore } from "./settings";
import { ChromeTabBridge, e2ePinnedTab } from "./tabs";

// Session storage stays out of reach of content scripts (default TRUSTED_CONTEXTS access level), so the approval key does too.
void chrome.storage.session.setAccessLevel?.({ accessLevel: "TRUSTED_CONTEXTS" });

const local = new ChromeStore(chrome.storage.local);
const session = new ChromeStore(chrome.storage.session);
const settings = new SettingsStore(local, session);
const api = new ApiClient({ baseUrl: async () => (await settings.get()).backendUrl, token: () => settings.token() });
const approvals = new ApprovalService(new WebCryptoHmacSigner(sessionKeyProvider(session)), session);
const health = new HealthMonitor(api, chromeBadge);
const router = new BackgroundRouter({
  api, approvals, settings, health,
  learned: new LearnedAnswers(local),
  tracker: new ApplicationTracker(api, local),
  duplicates: new DuplicateApplicationDetector(local),
  // __AF_E2E__ is false in dist/: the pinned-tab seam is compiled out of the production build.
  tabs: new ChromeTabBridge(__AF_E2E__ ? { pinnedTabId: e2ePinnedTab } : {}),
});

openPanelOnClick(chrome);
health.start();

chrome.runtime.onMessage.addListener((msg: { type?: string }, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || typeof msg?.type !== "string") return false;
  if (msg.type.startsWith("af:")) {
    router.handleContent(msg as ContentToBackground, sender, chrome.runtime.id).then(sendResponse, () => sendResponse(undefined));
    return true;
  }
  // Panel requests only come from our own extension pages (side panel), never from a web page's content script.
  const extensionOrigin = chrome.runtime.getURL("");
  if (!(sender.url ?? "").startsWith(extensionOrigin)) return false;
  void router.handlePanel(msg as PanelRequest).then(sendResponse);
  return true;
});
