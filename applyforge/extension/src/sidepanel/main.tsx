import { createRoot } from "react-dom/client";
import { App } from "./App";
import { chromeSend, createAppStore } from "./store";
import { E2E_TAB_KEY } from "../background/tabs";
import "./styles.css";

async function boot(): Promise<void> {
  // e2e build only (compiled out of dist/): `sidepanel.html?tabId=N` makes tab N the panel's target tab.
  if (__AF_E2E__) {
    const id = Number(new URLSearchParams(location.search).get("tabId"));
    if (Number.isInteger(id) && id > 0) await chrome.storage.session.set({ [E2E_TAB_KEY]: id });
  }
  const root = document.getElementById("root");
  if (root) createRoot(root).render(<App store={createAppStore(chromeSend)} />);
}
void boot();
