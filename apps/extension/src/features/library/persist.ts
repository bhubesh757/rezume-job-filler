// Loads and saves the résumé library (chrome.storage.local, falling back to localStorage outside the extension).
// Résumé bytes and text are never logged.
import { emptyLibrary } from "./library";
import { LIBRARY_STORAGE_KEY, type ResumeLibrary } from "./types";

type Listener = (library: ResumeLibrary) => void;
const listeners = new Set<Listener>();

function hasChromeStorage(): boolean {
  return typeof chrome !== "undefined" && Boolean(chrome.storage?.local);
}

function normalize(value: unknown): ResumeLibrary {
  if (!value || typeof value !== "object") return emptyLibrary();
  const record = value as Partial<ResumeLibrary>;
  if (record.schemaVersion !== 1 || !Array.isArray(record.versions)) return emptyLibrary();
  return {
    schemaVersion: 1,
    versions: record.versions.filter((item) => item && typeof item.id === "string" && item.file && typeof item.file.dataBase64 === "string"),
    ...(typeof record.selectedForAutofillId === "string" ? { selectedForAutofillId: record.selectedForAutofillId } : {}),
  };
}

export async function loadLibrary(): Promise<ResumeLibrary> {
  try {
    if (hasChromeStorage()) {
      const stored = await chrome.storage.local.get(LIBRARY_STORAGE_KEY);
      return normalize(stored[LIBRARY_STORAGE_KEY]);
    }
    if (typeof localStorage === "undefined") return emptyLibrary();
    const raw = localStorage.getItem(LIBRARY_STORAGE_KEY);
    return normalize(raw ? JSON.parse(raw) : undefined);
  } catch {
    return emptyLibrary();
  }
}

/** Saves the library and tells other open views. Rejects when storage is full or unavailable so the UI can say so. */
export async function saveLibrary(lib: ResumeLibrary): Promise<void> {
  try {
    if (hasChromeStorage()) await chrome.storage.local.set({ [LIBRARY_STORAGE_KEY]: lib });
    else if (typeof localStorage !== "undefined") localStorage.setItem(LIBRARY_STORAGE_KEY, JSON.stringify(lib));
  } catch {
    throw new Error("The résumé library could not be saved in this browser (storage may be full). Remove unused drafts and try again.");
  }
  notifyLibraryChanged(lib);
}

/** Lets views in this page stay in step (for example the Resume tab and the Autofill chooser). */
export function subscribeLibrary(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function notifyLibraryChanged(lib: ResumeLibrary): void {
  for (const listener of [...listeners]) listener(lib);
}
