import { afterEach, describe, expect, it, vi } from "vitest";
import type { TailoringSuggestion } from "@rezume/contracts";
import {
  addUploadedVersion, approveVersion, createDraftVersion, discardDraft, emptyLibrary, isAttachable, listChoices,
  renameVersion, restoreVersion, selectForAutofill, updateDraft, versionHistory,
} from "./library.ts";
import { decodeFile, encodeBlob, encodeFile, safeFileName } from "./files.ts";
import { loadLibrary, saveLibrary, subscribeLibrary } from "./persist.ts";
import { LIBRARY_STORAGE_KEY, type ResumeLibrary, type StoredResumeFile } from "./types.ts";
import { ALL_STORAGE_KEYS, createSampleProfile } from "../resume/storage.ts";
import { applySuggestion, needsEvidence, unsupportedClaims } from "../tailoring/applySuggestion.ts";
import { lineDiff } from "../tailoring/wordDiff.ts";

const file = (data: string, name = "cv.pdf"): StoredResumeFile => ({ fileName: name, mimeType: "application/pdf", size: data.length, dataBase64: btoa(data) });
const t = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, n));

function seeded() {
  const up = addUploadedVersion(emptyLibrary(), { name: "Original", file: file("one") }, t(1));
  const draft = createDraftVersion(up.library, { parentVersionId: up.version.id, name: "For Acme", origin: "tailored", file: file("two"), job: { title: "Engineer", company: "Acme" } }, t(2));
  return { lib: draft.library, upload: up.version, draft: draft.version };
}

describe("library operations", () => {
  it("adds uploads as approved originals and detects identical bytes", () => {
    const first = addUploadedVersion(emptyLibrary(), { name: " CV ", file: file("abc") }, t(1));
    expect(first.duplicate).toBe(false);
    expect(first.version).toMatchObject({ origin: "uploaded", status: "approved", name: "CV", rootId: first.version.id, createdAt: t(1).toISOString() });
    const again = addUploadedVersion(first.library, { name: "Other", file: file("abc", "renamed.pdf") }, t(2));
    expect(again.duplicate).toBe(true);
    expect(again.library).toBe(first.library);
    expect(again.version.id).toBe(first.version.id);
  });

  it("never mutates its input", () => {
    const { lib, draft } = seeded();
    const snapshot = structuredClone(lib);
    renameVersion(lib, draft.id, "x");
    approveVersion(lib, draft.id);
    discardDraft(lib, draft.id);
    restoreVersion(lib, draft.id);
    selectForAutofill(lib, lib.versions[0].id);
    expect(lib).toEqual(snapshot);
  });

  it("creates drafts linked to the parent and inheriting the root", () => {
    const { lib, upload, draft } = seeded();
    expect(draft).toMatchObject({ status: "draft", origin: "tailored", parentVersionId: upload.id, rootId: upload.id });
    const child = createDraftVersion(lib, { parentVersionId: draft.id, name: "Edit", origin: "edited", file: file("3") }, t(3));
    expect(child.version.rootId).toBe(upload.id);
    expect(() => createDraftVersion(lib, { parentVersionId: "missing", name: "x", origin: "edited", file: file("4") })).toThrow();
  });

  it("approves only drafts without unsupported claims", () => {
    const { lib, upload, draft } = seeded();
    expect(approveVersion(lib, draft.id, t(5)).versions.find((v) => v.id === draft.id)?.status).toBe("approved");
    expect(() => approveVersion(lib, upload.id)).toThrow();
    const flagged = createDraftVersion(lib, { parentVersionId: upload.id, name: "Risky", origin: "tailored", file: file("r"), unsupportedClaims: ["Led 40 people"] });
    expect(() => approveVersion(flagged.library, flagged.version.id)).toThrow(/unsupported/i);
    const resolved = updateDraft(flagged.library, flagged.version.id, { unsupportedClaims: [] });
    expect(approveVersion(resolved, flagged.version.id).versions.find((v) => v.id === flagged.version.id)?.status).toBe("approved");
    const approved = approveVersion(lib, draft.id);
    expect(() => approveVersion(approved, draft.id)).toThrow();
    expect(() => updateDraft(approved, draft.id, { unsupportedClaims: [] })).toThrow();
  });

  it("discards drafts only; originals and approved versions are kept", () => {
    const { lib, upload, draft } = seeded();
    expect(discardDraft(lib, draft.id).versions.map((v) => v.id)).toEqual([upload.id]);
    expect(() => discardDraft(lib, upload.id)).toThrow();
    expect(() => discardDraft(approveVersion(lib, draft.id), draft.id)).toThrow();
  });

  it("renames with trimming and rejects empty names", () => {
    const { lib, draft } = seeded();
    expect(renameVersion(lib, draft.id, "  Acme v2 ", t(9)).versions.find((v) => v.id === draft.id)).toMatchObject({ name: "Acme v2", updatedAt: t(9).toISOString() });
    expect(() => renameVersion(lib, draft.id, "   ")).toThrow();
  });

  it("restores as a new draft and leaves the old version alone", () => {
    const { lib, draft } = seeded();
    const approved = approveVersion(lib, draft.id, t(3));
    const restored = restoreVersion(approved, draft.id, t(4));
    expect(restored.version).toMatchObject({ status: "draft", parentVersionId: draft.id, origin: "tailored" });
    expect(restored.version.id).not.toBe(draft.id);
    expect(restored.library.versions.find((v) => v.id === draft.id)).toEqual(approved.versions.find((v) => v.id === draft.id));
    expect(restored.library.versions).toHaveLength(3);
  });

  it("lists choices per option, newest first", () => {
    const { lib, upload, draft } = seeded();
    const second = addUploadedVersion(lib, { name: "Newer", file: file("newer") }, t(10));
    expect(listChoices(second.library, "use-uploaded").map((v) => v.id)).toEqual([second.version.id, upload.id]);
    expect(listChoices(second.library, "use-app-version").map((v) => v.id)).toEqual([draft.id]);
    expect(listChoices(second.library, "tailor-for-job").map((v) => v.id)).toEqual([second.version.id, upload.id]);
    const archived: ResumeLibrary = { ...second.library, versions: second.library.versions.map((v) => v.id === upload.id ? { ...v, status: "archived" } : v) };
    expect(listChoices(archived, "use-uploaded").map((v) => v.id)).toEqual([second.version.id]);
  });

  it("only attachable versions can be selected for autofill", () => {
    const { lib, upload, draft } = seeded();
    expect(isAttachable(upload)).toBe(true);
    expect(isAttachable(draft)).toBe(false);
    expect(() => selectForAutofill(lib, draft.id)).toThrow();
    expect(selectForAutofill(lib, upload.id).selectedForAutofillId).toBe(upload.id);
    expect(selectForAutofill(selectForAutofill(lib, upload.id), undefined).selectedForAutofillId).toBeUndefined();
    const approved = approveVersion(lib, draft.id);
    expect(selectForAutofill(approved, draft.id).selectedForAutofillId).toBe(draft.id);
  });

  it("returns history oldest first for a root", () => {
    const { lib, upload, draft } = seeded();
    const other = addUploadedVersion(lib, { name: "Other", file: file("other") }, t(0));
    const restored = restoreVersion(other.library, draft.id, t(5));
    expect(versionHistory(restored.library, upload.id).map((v) => v.id)).toEqual([upload.id, draft.id, restored.version.id]);
  });
});

describe("files", () => {
  it("round-trips bytes exactly", async () => {
    const bytes = new Uint8Array(70000).map((_, i) => (i * 37) % 256);
    const stored = await encodeFile(new File([bytes], "My CV.pdf", { type: "application/pdf" }));
    expect(stored).toMatchObject({ fileName: "My CV.pdf", mimeType: "application/pdf", size: 70000 });
    const back = decodeFile(stored);
    expect(back.name).toBe("My CV.pdf");
    expect(new Uint8Array(await back.arrayBuffer())).toEqual(bytes);
  });
  it("infers a mime type from the extension", async () => {
    expect((await encodeBlob(new Blob(["x"]), "cv.docx")).mimeType).toContain("wordprocessingml");
  });
  it("makes safe file names", () => {
    expect(safeFileName("Jordan Avery – Acme/Backend", "pdf")).toBe("Jordan_Avery_Acme_Backend.pdf");
    expect(safeFileName("cv.PDF", ".pdf")).toBe("cv.pdf");
    expect(safeFileName("   ", "docx")).toBe("resume.docx");
    expect(safeFileName("Zoë", "txt")).toBe("Zoe.txt");
  });
});

describe("persistence", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("is covered by Delete my data", () => {
    expect(ALL_STORAGE_KEYS).toContain(LIBRARY_STORAGE_KEY);
  });
  it("saves to chrome.storage.local and notifies listeners", async () => {
    const store: Record<string, unknown> = {};
    vi.stubGlobal("chrome", { storage: { local: { get: vi.fn(async (k: string) => ({ [k]: store[k] })), set: vi.fn(async (v: Record<string, unknown>) => Object.assign(store, v)) } } });
    const heard = vi.fn();
    const off = subscribeLibrary(heard);
    const { lib } = seeded();
    await saveLibrary(lib);
    off();
    expect(heard).toHaveBeenCalledWith(lib);
    expect(await loadLibrary()).toEqual(lib);
  });
  it("returns an empty library for missing or malformed data", async () => {
    vi.stubGlobal("chrome", { storage: { local: { get: vi.fn(async () => ({ [LIBRARY_STORAGE_KEY]: { schemaVersion: 9 } })) } } });
    expect(await loadLibrary()).toEqual(emptyLibrary());
  });
  it("rejects when storage is full", async () => {
    vi.stubGlobal("chrome", { storage: { local: { set: vi.fn().mockRejectedValue(new Error("QUOTA")) } } });
    await expect(saveLibrary(emptyLibrary())).rejects.toThrow(/could not be saved/);
  });
});

describe("tailoring helpers", () => {
  const profile = createSampleProfile();
  const bullet = profile.experience[0].bullets[0];
  const suggestion = (over: Partial<TailoringSuggestion>): TailoringSuggestion => ({
    id: "s1", section: "experience", targetId: bullet.id, originalText: bullet.text, proposedText: "Built accessible UI components.",
    sourceFactIds: [bullet.id], matchedRequirements: [], rationale: "", confidence: "high", status: "needs_review", validationIssues: [], ...over,
  });

  it("applies an experience suggestion to a copy", () => {
    const next = applySuggestion(profile, suggestion({}));
    expect(next.experience[0].bullets[0]).toMatchObject({ id: bullet.id, text: "Built accessible UI components.", sourceType: "generated" });
    expect(profile.experience[0].bullets[0].text).toBe(bullet.text);
  });
  it("reorders skills without adding new ones", () => {
    const next = applySuggestion(profile, suggestion({ section: "skills", proposedText: "React, Kubernetes, TypeScript", sourceFactIds: [] }));
    expect(next.skills.map((s) => s.name)).toEqual(["React", "TypeScript", "Node.js", "Accessibility"]);
  });
  it("requires evidence for flagged or uncited changes", () => {
    expect(needsEvidence(suggestion({}))).toBe(false);
    expect(needsEvidence(suggestion({ validationIssues: ["new metric"] }))).toBe(true);
    expect(needsEvidence(suggestion({ sourceFactIds: [] }))).toBe(true);
    const accepted = [suggestion({ status: "accepted", sourceFactIds: [] })];
    expect(unsupportedClaims(accepted, {})).toEqual(["Built accessible UI components."]);
    expect(unsupportedClaims(accepted, { s1: "2024 review" })).toEqual([]);
  });
  it("diffs documents by line", () => {
    expect(lineDiff("a\nb\nc", "a\nB\nc").map((s) => s.kind)).toEqual(["same", "removed", "added", "same"]);
  });
});

describe("exporter files", () => {
  it("returns a stored PDF and DOCX instead of downloading", async () => {
    const { buildDocxFile, buildPdfFile } = await import("../resume/exporter.ts");
    const profile = createSampleProfile();
    const pdf = await buildPdfFile(profile, "clear", undefined, "Riley Chen Acme");
    expect(pdf).toMatchObject({ fileName: "Riley_Chen_Acme.pdf", mimeType: "application/pdf" });
    expect(atob(pdf.dataBase64).startsWith("%PDF")).toBe(true);
    const docx = await buildDocxFile(profile);
    expect(docx.fileName).toBe("Riley_Chen.docx");
    expect(atob(docx.dataBase64).startsWith("PK")).toBe(true);
  });
});
