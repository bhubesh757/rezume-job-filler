// TabBridge: the active tab, on-demand injection of content.js (chrome.scripting + activeTab) and typed messaging.
import type { ContentReplies, ContentRequest, Reply } from "../shared/messages";

export interface TabBridge {
  activeTab(): Promise<{ id: number; url: string }>;
  send<K extends ContentRequest["type"]>(tabId: number, msg: Extract<ContentRequest, { type: K }>): Promise<ContentReplies[K]>;
}

/** chrome.storage.session key the e2e build's side panel writes from `?tabId=` (see e2ePinnedTab). */
export const E2E_TAB_KEY = "af.e2e.tabId";

/**
 * TEST-ONLY seam, wired only when __AF_E2E__ (dist-e2e/). Playwright opens the side panel page in a tab, so "the active
 * tab" would be the panel itself; the e2e build lets that page name the form's tab instead. Production never reads it.
 */
export async function e2ePinnedTab(): Promise<number | undefined> {
  const v = (await chrome.storage.session.get(E2E_TAB_KEY))[E2E_TAB_KEY];
  return typeof v === "number" && Number.isInteger(v) && v > 0 ? v : undefined;
}

export interface ChromeTabBridgeOptions { pinnedTabId?: () => Promise<number | undefined> }

export class ChromeTabBridge implements TabBridge {
  constructor(private readonly options: ChromeTabBridgeOptions = {}) {}

  async activeTab(): Promise<{ id: number; url: string }> {
    const pinned = await this.options.pinnedTabId?.();
    if (pinned !== undefined) {
      const tab = await chrome.tabs.get(pinned);
      return { id: pinned, url: tab.url ?? "" };
    }
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (!tab?.id) throw new Error("No active tab.");
    return { id: tab.id, url: tab.url ?? "" };
  }

  private async inject(tabId: number): Promise<void> {
    await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
  }

  async send<K extends ContentRequest["type"]>(tabId: number, msg: Extract<ContentRequest, { type: K }>): Promise<ContentReplies[K]> {
    let reply: Reply<ContentReplies[K]> | undefined;
    try { reply = await chrome.tabs.sendMessage(tabId, msg); } catch { reply = undefined; }
    if (!reply) {
      try { await this.inject(tabId); } catch (e) {
        throw new Error(`ApplyForge can't read this tab (${e instanceof Error ? e.message : "no access"}). Click the ApplyForge icon on the job page, or allow the site in Settings.`);
      }
      reply = await chrome.tabs.sendMessage(tabId, msg);
    }
    if (!reply) throw new Error("The page did not answer.");
    if (!reply.ok) throw new Error(reply.error);
    return reply.data;
  }
}
