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
  RJF_UNDO_ACTIVE_TAB: "RJF_UNDO_FIELDS",
};

async function activeTab() {
  if (!chromeApi) throw new Error("Chrome extension APIs are not available.");
  const [tab] = await chromeApi.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab?.id) throw new Error("Could not access the active tab. Open a normal web page and try again.");
  const url = tab.url ?? "";
  if (/^(chrome|chrome-extension|devtools|edge|about):/i.test(url)) {
    throw new Error("Chrome does not allow form access on this page. Open the employer's application page instead.");
  }
  return tab;
}

async function routeToPage(message: Record<string, unknown>) {
  const tab = await activeTab();
  try {
    await chromeApi!.scripting.executeScript({ target: { tabId: tab.id! }, files: ["content.js"] });
  } catch {
    throw new Error("Chrome has not allowed Rezume Job Filler to read this page. Click Scan again and choose Allow when Chrome asks, or click the extension icon while this tab is open.");
  }
  const action = FORWARDED[String(message.type)];
  if (!action) throw new Error("Unknown autofill action.");
  const payload: Record<string, unknown> = { type: action };
  if (Array.isArray(message.fields)) payload.fields = message.fields;
  const response = await chromeApi!.tabs.sendMessage(tab.id!, payload);
  if (!response || typeof response !== "object") throw new Error("The page did not respond. Refresh it and ask the extension to scan again.");
  return response;
}

chromeApi?.runtime.onMessage.addListener((message, _sender, respond) => {
  if (!Object.hasOwn(FORWARDED, String(message.type))) return false;
  void routeToPage(message)
    .then(respond)
    .catch((error: unknown) => respond({ ok: false, error: error instanceof Error ? error.message : "The page could not be reached." }));
  return true;
});

