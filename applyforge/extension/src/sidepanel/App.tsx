import { useEffect } from "react";
import { StoreContext, useAppStore } from "./context";
import type { AppStore, Screen } from "./store";
import { JobScreen, TAILORING } from "./screens/JobScreen";
import { Steps } from "./components/Steps";
import { FillScreen } from "./screens/FillScreen";
import { ReviewScreen } from "./screens/ReviewScreen";
import { TrackerScreen } from "./screens/TrackerScreen";
import { SettingsScreen } from "./screens/SettingsScreen";

const TABS: Array<[Screen, string]> = [["job", "Job"], ["fill", "Fill"], ["review", "Review"], ["tracker", "Tracker"], ["settings", "Settings"]];

function Shell() {
  const useStore = useAppStore();
  const screen = useStore((s) => s.screen);
  const busy = useStore((s) => s.busy);
  const error = useStore((s) => s.error);
  const notice = useStore((s) => s.notice);
  const health = useStore((s) => s.health);
  const step = useStore((s) => (s.screen === "review" ? 3 : s.screen === "fill" || s.autoApplying ? 2 : s.tailored || s.busy === TAILORING ? 1 : s.detect ? 0 : -1));
  const { setScreen, refreshHealth, loadSettings } = useStore.getState();
  useEffect(() => { void refreshHealth(); void loadSettings(); }, [refreshHealth, loadSettings]);
  return (
    <div className="app">
      <header>
        <h1>ApplyForge</h1>
        <span className={`health ${health?.online ? "on" : "off"}`} data-testid="health">{health ? (health.online ? "Backend online" : "Offline (rules only)") : "…"}</span>
      </header>
      <nav aria-label="Screens">
        {TABS.map(([id, label]) => <button key={id} type="button" aria-current={screen === id ? "page" : undefined} onClick={() => setScreen(id)}>{label}</button>)}
      </nav>
      {step >= 0 ? <Steps current={step} /> : null}
      {busy && busy !== TAILORING ? <p className="busy" role="status">{busy}…</p> : null}
      {error ? <p className="error" role="alert">{error}</p> : null}
      {notice && !error ? <p className="notice" role="status">{notice}</p> : null}
      <main key={screen} className="screen">
        {screen === "job" ? <JobScreen /> : screen === "fill" ? <FillScreen /> : screen === "review" ? <ReviewScreen /> : screen === "tracker" ? <TrackerScreen /> : <SettingsScreen />}
      </main>
    </div>
  );
}

export function App({ store }: { store: AppStore }) {
  return <StoreContext.Provider value={store}><Shell /></StoreContext.Provider>;
}
