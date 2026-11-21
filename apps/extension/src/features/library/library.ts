// Pure résumé-library operations. No chrome calls, no logging, and inputs are never mutated:
// every function returns new objects. Persistence lives in persist.ts.
import type { ResumeProfile } from "@rezume/contracts";
import type { ResumeChoiceKind, ResumeJobContext, ResumeLibrary, ResumeVersion, StoredResumeFile } from "./types";

function newId(): string {
  return typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `v-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function find(lib: ResumeLibrary, id: string): ResumeVersion {
  const version = lib.versions.find((item) => item.id === id);
  if (!version) throw new Error("That résumé version no longer exists.");
  return version;
}

function replace(lib: ResumeLibrary, next: ResumeVersion): ResumeLibrary {
  return { ...lib, versions: lib.versions.map((item) => item.id === next.id ? next : item) };
}

/** Sorts by creation time; versions created at the same instant keep the order they were added in. */
function byCreated(list: ResumeVersion[], all: ResumeVersion[], direction: 1 | -1): ResumeVersion[] {
  const order = new Map(all.map((item, index) => [item.id, index]));
  return [...list].sort((a, b) => direction * (a.createdAt.localeCompare(b.createdAt) || (order.get(a.id)! - order.get(b.id)!)));
}

export function emptyLibrary(): ResumeLibrary {
  return { schemaVersion: 1, versions: [] };
}

/** Stores an imported file exactly as uploaded. Identical bytes are not stored twice. */
export function addUploadedVersion(
  lib: ResumeLibrary,
  input: { name: string; file: StoredResumeFile; profile?: ResumeProfile },
  now: Date = new Date(),
): { library: ResumeLibrary; version: ResumeVersion; duplicate: boolean } {
  const existing = lib.versions.find((item) => item.origin === "uploaded" && item.file.dataBase64 === input.file.dataBase64);
  if (existing) return { library: lib, version: existing, duplicate: true };
  const id = newId();
  const stamp = now.toISOString();
  const version: ResumeVersion = {
    id, rootId: id, name: input.name.trim() || input.file.fileName, origin: "uploaded", status: "approved",
    createdAt: stamp, updatedAt: stamp, file: { ...input.file },
    ...(input.profile ? { profile: structuredClone(input.profile) } : {}),
  };
  return { library: { ...lib, versions: [...lib.versions, version] }, version, duplicate: false };
}

/** Creates a new draft derived from an existing version. The parent is never changed. */
export function createDraftVersion(
  lib: ResumeLibrary,
  input: {
    parentVersionId: string; name: string; origin: "tailored" | "edited"; file: StoredResumeFile;
    profile?: ResumeProfile; job?: ResumeJobContext; ats?: ResumeVersion["ats"]; unsupportedClaims?: string[];
  },
  now: Date = new Date(),
): { library: ResumeLibrary; version: ResumeVersion } {
  const parent = lib.versions.find((item) => item.id === input.parentVersionId);
  if (!parent) throw new Error("The source résumé for this draft could not be found.");
  const stamp = now.toISOString();
  const version: ResumeVersion = {
    id: newId(), rootId: parent.rootId, parentVersionId: parent.id,
    name: input.name.trim() || `${parent.name} (draft)`, origin: input.origin, status: "draft",
    createdAt: stamp, updatedAt: stamp, file: { ...input.file },
    ...(input.profile ? { profile: structuredClone(input.profile) } : {}),
    ...(input.job ? { job: { ...input.job } } : {}),
    ...(input.ats ? { ats: structuredClone(input.ats) } : {}),
    unsupportedClaims: [...(input.unsupportedClaims ?? [])],
  };
  return { library: { ...lib, versions: [...lib.versions, version] }, version };
}

/** Changes a draft's content (approved versions and uploads are immutable). */
export function updateDraft(
  lib: ResumeLibrary,
  id: string,
  patch: Partial<Pick<ResumeVersion, "file" | "profile" | "job" | "ats" | "unsupportedClaims">>,
  now: Date = new Date(),
): ResumeLibrary {
  const version = find(lib, id);
  if (version.status !== "draft") throw new Error("Only drafts can be changed. Restore this version as a new draft to edit it.");
  return replace(lib, { ...version, ...structuredClone(patch), updatedAt: now.toISOString() });
}

export function approveVersion(lib: ResumeLibrary, id: string, now: Date = new Date()): ResumeLibrary {
  const version = find(lib, id);
  if (version.status !== "draft") throw new Error("Only drafts can be approved.");
  if (version.unsupportedClaims?.length) throw new Error("Resolve every unsupported statement (add evidence or remove it) before approving.");
  return replace(lib, { ...version, status: "approved", updatedAt: now.toISOString() });
}

export function discardDraft(lib: ResumeLibrary, id: string): ResumeLibrary {
  const version = find(lib, id);
  if (version.status !== "draft") throw new Error("Only drafts can be discarded. Originals and approved versions are kept.");
  return {
    ...lib,
    versions: lib.versions.filter((item) => item.id !== id),
    ...(lib.selectedForAutofillId === id ? { selectedForAutofillId: undefined } : {}),
  };
}

export function renameVersion(lib: ResumeLibrary, id: string, name: string, now: Date = new Date()): ResumeLibrary {
  const trimmed = name.trim();
  if (!trimmed) throw new Error("Give the version a name.");
  const version = find(lib, id);
  return replace(lib, { ...version, name: trimmed, updatedAt: now.toISOString() });
}

/** Starts a new draft from any earlier version. The earlier version is left exactly as it was. */
export function restoreVersion(lib: ResumeLibrary, id: string, now: Date = new Date()): { library: ResumeLibrary; version: ResumeVersion } {
  const source = find(lib, id);
  return createDraftVersion(lib, {
    parentVersionId: source.id,
    name: `${source.name} (restored)`,
    origin: source.origin === "uploaded" ? "edited" : source.origin,
    file: source.file,
    profile: source.profile,
    job: source.job,
    ats: source.ats,
    unsupportedClaims: source.unsupportedClaims,
  }, now);
}

export function listChoices(lib: ResumeLibrary, kind: ResumeChoiceKind): ResumeVersion[] {
  const live = lib.versions.filter((item) => item.status !== "archived");
  const pick = (keep: (item: ResumeVersion) => boolean) => byCreated(live.filter(keep), lib.versions, -1);
  if (kind === "use-uploaded") return pick((item) => item.origin === "uploaded");
  if (kind === "use-app-version") return pick((item) => item.origin === "tailored" || item.origin === "edited");
  return pick((item) => item.origin === "uploaded" && item.status === "approved");
}

export function isAttachable(v: ResumeVersion): boolean {
  if (v.status === "archived") return false;
  return v.origin === "uploaded" || v.status === "approved";
}

export function selectForAutofill(lib: ResumeLibrary, id: string | undefined): ResumeLibrary {
  if (id === undefined) return { ...lib, selectedForAutofillId: undefined };
  const version = find(lib, id);
  if (!isAttachable(version)) throw new Error("Approve this draft before using it in an application.");
  return { ...lib, selectedForAutofillId: id };
}

export function versionHistory(lib: ResumeLibrary, rootId: string): ResumeVersion[] {
  return byCreated(lib.versions.filter((item) => item.rootId === rootId), lib.versions, 1);
}

/** Short, user-facing file type label. */
export function fileKind(file: StoredResumeFile): "PDF" | "DOCX" | "TXT" | "File" {
  const ext = file.fileName.split(".").pop()?.toLowerCase();
  if (file.mimeType === "application/pdf" || ext === "pdf") return "PDF";
  if (file.mimeType.includes("wordprocessingml") || ext === "docx") return "DOCX";
  if (file.mimeType === "text/plain" || ext === "txt") return "TXT";
  return "File";
}
