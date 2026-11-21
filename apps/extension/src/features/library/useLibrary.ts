// Shared React state + side effects for the résumé library. Nothing here logs résumé or job text.
import { friendlyConnectionError } from "../autofill/connection";
import { useCallback, useEffect, useRef, useState } from "react";
import type { AtsReport, ResumeProfile } from "@rezume/contracts";
import { apiPost } from "../connection/apiConfig";
import { encodeFile, decodeFile } from "./files";
import { addUploadedVersion, emptyLibrary } from "./library";
import { loadLibrary, saveLibrary, subscribeLibrary } from "./persist";
import type { ResumeLibrary, ResumeVersion } from "./types";

export function useLibrary() {
  const [library, setLibrary] = useState<ResumeLibrary>(emptyLibrary);
  const [loaded, setLoaded] = useState(false);
  const latest = useRef(library);
  latest.current = library;

  useEffect(() => {
    let alive = true;
    void loadLibrary().then((lib) => { if (alive) { setLibrary(lib); setLoaded(true); } });
    const off = subscribeLibrary((lib) => { if (alive) setLibrary(lib); });
    return () => { alive = false; off(); };
  }, []);

  /** Applies a pure library change and saves it. Throws (with a user-facing message) when the change or save fails. */
  const commit = useCallback(async (change: (lib: ResumeLibrary) => ResumeLibrary): Promise<ResumeLibrary> => {
    const next = change(latest.current);
    await saveLibrary(next);
    latest.current = next;
    setLibrary(next);
    return next;
  }, []);

  return { library, loaded, commit };
}

/** Reads an imported file locally (never uploaded) and returns the stored bytes plus a parsed draft when possible. */
export async function prepareUpload(file: File): Promise<{ name: string; stored: Awaited<ReturnType<typeof encodeFile>>; profile?: ResumeProfile }> {
  if (file.size > 12 * 1024 * 1024) throw new Error("Choose a file smaller than 12 MB.");
  const stored = await encodeFile(file);
  let profile: ResumeProfile | undefined;
  try {
    const { extractResumeText, profileDraftFromText } = await import("../resume/importer");
    profile = profileDraftFromText(await extractResumeText(file));
  } catch { profile = undefined; /* The file is still kept exactly as uploaded. */ }
  return { name: file.name.replace(/\.[^.]+$/, ""), stored, profile };
}

export async function importIntoLibrary(commit: ReturnType<typeof useLibrary>["commit"], file: File): Promise<{ version: ResumeVersion; duplicate: boolean }> {
  const { name, stored, profile } = await prepareUpload(file);
  let result: { version: ResumeVersion; duplicate: boolean } | undefined;
  await commit((lib) => {
    const added = addUploadedVersion(lib, { name, file: stored, profile });
    result = { version: added.version, duplicate: added.duplicate };
    return added.library;
  });
  return result!;
}

/** The facts stored with a version, or a fresh local parse of its file. */
export async function profileOfVersion(version: ResumeVersion): Promise<ResumeProfile | undefined> {
  if (version.profile) return version.profile;
  try {
    const { extractResumeText, profileDraftFromText } = await import("../resume/importer");
    return profileDraftFromText(await extractResumeText(decodeFile(version.file)));
  } catch { return undefined; }
}

export const SEND_WARNING = "Send this résumé content and the job description to the API configured for this extension? Continue only if you trust that API.";

/** Runs the ATS check. Callers must confirm with the user first (SEND_WARNING). */
export function requestAts(profile: ResumeProfile, jobDescription: string): Promise<AtsReport> {
  return apiPost<AtsReport>("/api/ats", { profile, jobDescription });
}

/** Reads visible text from the active tab. Only call this from a user click. */
export async function readActivePageText(): Promise<string> {
  const runtime = (globalThis as typeof globalThis & { chrome?: { runtime?: { sendMessage?: (m: unknown) => Promise<unknown> } } }).chrome?.runtime;
  if (!runtime?.sendMessage) throw new Error("Open this panel from the installed Chrome extension to read the job page.");
  const result = await runtime.sendMessage({ type: "RJF_PAGE_TEXT_ACTIVE_TAB" }).catch((error: unknown) => { throw new Error(friendlyConnectionError(error)); }) as { ok?: boolean; text?: unknown; error?: unknown } | undefined;
  if (!result || result.ok === false) throw new Error(typeof result?.error === "string" ? result.error : "The page text could not be read.");
  return typeof result.text === "string" ? result.text : "";
}
