// Minimal chrome.runtime stand-in so the content script installs its message listener.
const listeners: unknown[] = [];
(globalThis as any).__rjfListeners = listeners;
// Messages the page engine broadcasts (RJF_FILL_PROGRESS, RJF_STOP_REQUESTED) are kept on window.__rjfSent for checks.
const sent: unknown[] = [];
(globalThis as any).__rjfSent = sent;
(globalThis as any).chrome = { runtime: {
  onMessage: { addListener: (l: unknown) => listeners.push(l) },
  sendMessage: (m: unknown) => { sent.push(JSON.parse(JSON.stringify(m))); return Promise.resolve(undefined); },
} };
