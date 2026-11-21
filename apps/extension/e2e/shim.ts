// Minimal chrome.runtime stand-in so the content script installs its message listener.
const listeners: unknown[] = [];
(globalThis as any).__rjfListeners = listeners;
(globalThis as any).chrome = { runtime: { onMessage: { addListener: (l: unknown) => listeners.push(l) } } };
