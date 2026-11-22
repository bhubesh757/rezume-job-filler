// chrome.runtime stand-in so the page engine installs its message listener in a plain page.
const listeners: unknown[] = [];
(globalThis as any).__rjfListeners = listeners;
(globalThis as any).chrome = { runtime: { onMessage: { addListener: (l: unknown) => listeners.push(l) } } };
