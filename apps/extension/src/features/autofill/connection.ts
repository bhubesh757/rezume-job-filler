/** Build id of this panel bundle (see vite.config.ts); "dev" outside a Vite build. */
export const PANEL_BUILD = typeof __RJF_BUILD__ === "string" ? __RJF_BUILD__ : "dev";

/** True when the background answered with a different build, i.e. Chrome is still running old extension code. */
export function isStaleBuild(backgroundBuild: unknown, panelBuild = PANEL_BUILD): boolean {
  if (panelBuild === "dev") return false;
  return typeof backgroundBuild !== "string" || backgroundBuild !== panelBuild;
}

const LOST = /receiving end does not exist|could not establish connection|extension context invalidated|message port closed/i;

/** Turns Chrome's raw messaging errors into an instruction the user can act on. */
export function friendlyConnectionError(error: unknown): string {
  const raw = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  if (LOST.test(raw)) return "Rezume Job Filler lost its connection to Chrome (usually after an update). Click Reload extension, or reload it in chrome://extensions, then refresh the job page and scan again.";
  return raw || "The page could not be reached.";
}
