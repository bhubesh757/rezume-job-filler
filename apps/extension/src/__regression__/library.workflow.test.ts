// Regression tests for the résumé library workflow (contract: features/library/types.ts + library.ts/files.ts).
// Every input library is deep-frozen, so any in-place mutation by the code under test fails loudly.
import { describe, expect, it } from "vitest";
import {
  addUploadedVersion, approveVersion, createDraftVersion, discardDraft, emptyLibrary, isAttachable, listChoices,
  renameVersion, restoreVersion, selectForAutofill, versionHistory,
} from "../features/library/library.ts";
import { decodeFile, encodeFile, safeFileName } from "../features/library/files.ts";
import type { ResumeLibrary, ResumeVersion } from "../features/library/types.ts";
import { at, clone, deepFreeze, fromBase64, libraryOf, pdfBytes, sentinelProfile, storedFile, toBase64 } from "./helpers.ts";

const JOB = { title: "Backend Engineer", company: "Acme (fictional)", description: "Build APIs in Node.js." };

/** Library with one original upload (id = rootId). */
function withUpload(name = "My resume", tag = "original") {
  const res = addUploadedVersion(deepFreeze(emptyLibrary()), { name, file: storedFile("Jordan_Avery.pdf", tag), profile: sentinelProfile() }, at(1));
  return { library: deepFreeze(res.library), upload: res.version };
}

/** Upload → tailored draft → approved. */
function withApprovedTailored() {
  const { library, upload } = withUpload();
  const draft = createDraftVersion(library, { parentVersionId: upload.id, name: "Acme backend", origin: "tailored", file: storedFile("Jordan_Avery_Acme.pdf", "tailored"), profile: sentinelProfile(), job: JOB }, at(2));
  const approved = deepFreeze(approveVersion(deepFreeze(draft.library), draft.version.id, at(3)));
  const version = approved.versions.find((v) => v.id === draft.version.id)!;
  return { library: approved, upload, tailored: version };
}

const byId = (lib: ResumeLibrary, id: string) => lib.versions.find((v) => v.id === id);

describe("emptyLibrary", () => {
  it("starts with schema version 1 and no versions or selection", () => {
    const lib = emptyLibrary();
    expect(lib.schemaVersion).toBe(1);
    expect(lib.versions).toEqual([]);
    expect(lib.selectedForAutofillId).toBeUndefined();
  });
});

describe("uploads (Option 2: use an uploaded résumé as-is)", () => {
  it("stores an original upload as approved, origin uploaded, rootId = id, bytes untouched", () => {
    const file = storedFile("Jordan_Avery.pdf", "original");
    const { library, version, duplicate } = addUploadedVersion(deepFreeze(emptyLibrary()), { name: "  My resume ", file }, at(1));
    expect(duplicate).toBe(false);
    expect(version.origin).toBe("uploaded");
    expect(version.status).toBe("approved");
    expect(version.rootId).toBe(version.id);
    expect(version.parentVersionId).toBeUndefined();
    expect(version.file).toEqual(file);
    expect(version.createdAt).toBe(at(1).toISOString());
    expect(library.versions).toHaveLength(1);
  });

  it("dedupes an identical upload: returns the existing version, duplicate:true, library unchanged", () => {
    const { library, upload } = withUpload();
    const before = clone(library);
    const again = addUploadedVersion(library, { name: "Same file, new name", file: { ...storedFile("renamed.pdf", "original") } }, at(5));
    expect(again.duplicate).toBe(true);
    expect(again.version.id).toBe(upload.id);
    expect(again.library).toEqual(before);
    expect(again.library.versions).toHaveLength(1);
  });

  it("keeps different bytes as a separate original", () => {
    const { library } = withUpload();
    const other = addUploadedVersion(library, { name: "Other", file: storedFile("Jordan_Avery_v2.pdf", "different") }, at(2));
    expect(other.duplicate).toBe(false);
    expect(other.library.versions).toHaveLength(2);
    expect(other.version.rootId).toBe(other.version.id);
  });

  it("is offered under use-uploaded, attachable, and selecting it changes nothing else", () => {
    const { library, upload } = withUpload();
    expect(listChoices(library, "use-uploaded").map((v) => v.id)).toEqual([upload.id]);
    expect(isAttachable(upload)).toBe(true);
    const selected = libraryOf(selectForAutofill(library, upload.id));
    expect(selected.selectedForAutofillId).toBe(upload.id);
    expect(selected.versions).toEqual(library.versions);
  });
});

describe("Option 1: tailor for this job (tailoring optional)", () => {
  it("offers uploaded sources only", () => {
    const { library, upload } = withApprovedTailored();
    expect(listChoices(library, "tailor-for-job").map((v) => v.id)).toEqual([upload.id]);
  });

  it("no-tailoring path: the chosen source is used as-is and no new version is created", () => {
    const { library, upload } = withUpload();
    const [source] = listChoices(library, "tailor-for-job");
    const selected = libraryOf(selectForAutofill(library, source.id));
    expect(selected.versions).toHaveLength(library.versions.length);
    expect(selected.versions).toEqual(library.versions);
    expect(selected.selectedForAutofillId).toBe(upload.id);
    expect(byId(selected, upload.id)!.file.dataBase64).toBe(upload.file.dataBase64);
  });

  it("tailoring path: draft (not attachable) → approve → attachable and selectable", () => {
    const { library, upload } = withUpload();
    const draft = createDraftVersion(library, { parentVersionId: upload.id, name: "Acme backend", origin: "tailored", file: storedFile("Jordan_Avery_Acme.pdf", "tailored"), job: JOB }, at(2));
    expect(draft.version.status).toBe("draft");
    expect(draft.version.origin).toBe("tailored");
    expect(draft.version.rootId).toBe(upload.id);
    expect(draft.version.parentVersionId).toBe(upload.id);
    expect(draft.version.job).toEqual(JOB);
    expect(isAttachable(draft.version)).toBe(false);
    expect(() => selectForAutofill(deepFreeze(draft.library), draft.version.id)).toThrow();

    const approved = approveVersion(deepFreeze(draft.library), draft.version.id, at(3));
    const v = byId(approved, draft.version.id)!;
    expect(v.status).toBe("approved");
    expect(isAttachable(v)).toBe(true);
    expect(libraryOf(selectForAutofill(deepFreeze(approved), v.id)).selectedForAutofillId).toBe(v.id);
  });

  it("createDraftVersion throws when the parent does not exist", () => {
    const { library } = withUpload();
    expect(() => createDraftVersion(library, { parentVersionId: "nope", name: "x", origin: "tailored", file: storedFile("x.pdf", "x") }, at(2))).toThrow();
  });

  it("drafts derived from a derived version inherit the original rootId", () => {
    const { library, upload, tailored } = withApprovedTailored();
    const edited = createDraftVersion(library, { parentVersionId: tailored.id, name: "Acme v2", origin: "edited", file: storedFile("Jordan_Avery_Acme_v2.pdf", "edited") }, at(4));
    expect(edited.version.rootId).toBe(upload.id);
    expect(edited.version.parentVersionId).toBe(tailored.id);
    expect(edited.version.origin).toBe("edited");
  });
});

describe("Option 3: use a version tailored/edited in this app", () => {
  it("lists tailored and edited versions newest first, never uploads or archived ones", () => {
    const { library, upload, tailored } = withApprovedTailored();
    const edited = createDraftVersion(library, { parentVersionId: upload.id, name: "General edit", origin: "edited", file: storedFile("Jordan_Avery_edit.pdf", "edited") }, at(10));
    const editedApproved = approveVersion(deepFreeze(edited.library), edited.version.id, at(11));
    const archived: ResumeVersion = { ...clone(tailored), id: "archived-1", name: "Old", status: "archived", createdAt: at(20).toISOString(), updatedAt: at(20).toISOString() };
    const lib = deepFreeze({ ...clone(editedApproved), versions: [...clone(editedApproved).versions, archived] });
    const ids = listChoices(lib, "use-app-version").map((v) => v.id);
    expect(ids).toEqual([edited.version.id, tailored.id]);
    expect(ids).not.toContain(upload.id);
    expect(ids).not.toContain("archived-1");
    expect(isAttachable(archived)).toBe(false);
  });

  it("selecting a previously tailored version keeps its exact bytes and every other version", () => {
    const { library, upload, tailored } = withApprovedTailored();
    const selected = libraryOf(selectForAutofill(library, tailored.id));
    expect(selected.selectedForAutofillId).toBe(tailored.id);
    expect(selected.versions).toEqual(library.versions);
    const chosen = byId(selected, selected.selectedForAutofillId!)!;
    expect(chosen.file.dataBase64).toBe(storedFile("x", "tailored").dataBase64);
    expect(chosen.file.dataBase64).not.toBe(upload.file.dataBase64);
  });

  it("selectForAutofill(undefined) clears the selection; unknown ids throw", () => {
    const { library, tailored } = withApprovedTailored();
    const selected = deepFreeze(libraryOf(selectForAutofill(library, tailored.id)));
    expect(libraryOf(selectForAutofill(selected, undefined)).selectedForAutofillId).toBeUndefined();
    expect(() => selectForAutofill(library, "missing")).toThrow();
  });

  it("uploads with archived status are not offered and not attachable", () => {
    const { library, upload } = withUpload();
    const lib = deepFreeze({ ...clone(library), versions: [{ ...clone(upload), status: "archived" as const }] });
    expect(listChoices(lib, "use-uploaded")).toEqual([]);
    expect(listChoices(lib, "tailor-for-job")).toEqual([]);
    expect(isAttachable(lib.versions[0])).toBe(false);
  });
});

describe("approval rules", () => {
  it("blocks approval while unsupported claims remain", () => {
    const { library, upload } = withUpload();
    const draft = createDraftVersion(library, { parentVersionId: upload.id, name: "Risky", origin: "tailored", file: storedFile("r.pdf", "risky"), unsupportedClaims: ["Managed a team of 40"] }, at(2));
    const lib = deepFreeze(draft.library);
    expect(() => approveVersion(lib, draft.version.id, at(3))).toThrow();
    expect(byId(lib, draft.version.id)!.status).toBe("draft");
    expect(isAttachable(byId(lib, draft.version.id)!)).toBe(false);
  });

  it("only drafts can be approved or discarded", () => {
    const { library, upload, tailored } = withApprovedTailored();
    expect(() => approveVersion(library, tailored.id, at(5))).toThrow();
    expect(() => approveVersion(library, upload.id, at(5))).toThrow();
    expect(() => discardDraft(library, tailored.id)).toThrow();
    expect(() => discardDraft(library, upload.id)).toThrow();
  });
});

describe("naming", () => {
  it("renames with trimming and leaves bytes and identity alone", () => {
    const { library, upload } = withUpload();
    const draft = createDraftVersion(library, { parentVersionId: upload.id, name: "Draft", origin: "edited", file: storedFile("d.pdf", "draft") }, at(2));
    const renamed = renameVersion(deepFreeze(draft.library), draft.version.id, "   Acme – final  ", at(3));
    const v = byId(renamed, draft.version.id)!;
    expect(v.name).toBe("Acme – final");
    expect(v.file).toEqual(draft.version.file);
    expect(v.rootId).toBe(draft.version.rootId);
    expect(v.updatedAt).toBe(at(3).toISOString());
    expect(byId(renamed, upload.id)).toEqual(upload);
  });

  it("renaming an upload keeps its file bytes exactly", () => {
    const { library, upload } = withUpload();
    const renamed = renameVersion(library, upload.id, "Original 2026", at(4));
    expect(byId(renamed, upload.id)!.name).toBe("Original 2026");
    expect(byId(renamed, upload.id)!.file).toEqual(upload.file);
  });

  it("rejects empty names", () => {
    const { library, upload } = withUpload();
    expect(() => renameVersion(library, upload.id, "   ", at(2))).toThrow();
    expect(() => renameVersion(library, upload.id, "", at(2))).toThrow();
  });
});

describe("version preservation", () => {
  it("discarding a draft removes only that draft", () => {
    const { library, upload, tailored } = withApprovedTailored();
    const draft = createDraftVersion(library, { parentVersionId: tailored.id, name: "Scratch", origin: "edited", file: storedFile("s.pdf", "scratch") }, at(6));
    const after = discardDraft(deepFreeze(draft.library), draft.version.id);
    expect(after.versions.map((v) => v.id).sort()).toEqual([upload.id, tailored.id].sort());
    expect(byId(after, upload.id)).toEqual(upload);
    expect(byId(after, tailored.id)).toEqual(tailored);
  });

  it("restore creates a new draft copy and leaves the old version untouched", () => {
    const { library, upload, tailored } = withApprovedTailored();
    const restored = restoreVersion(library, tailored.id, at(7));
    expect(restored.version.id).not.toBe(tailored.id);
    expect(restored.version.status).toBe("draft");
    expect(restored.version.parentVersionId).toBe(tailored.id);
    expect(restored.version.rootId).toBe(upload.id);
    expect(restored.version.file).toEqual(tailored.file);
    expect(restored.library.versions).toHaveLength(library.versions.length + 1);
    expect(byId(restored.library, tailored.id)).toEqual(tailored);
    expect(byId(restored.library, upload.id)).toEqual(upload);
  });

  it("originals and approved versions survive a whole workflow byte-for-byte", () => {
    const { library, upload, tailored } = withApprovedTailored();
    const snapshot = clone([upload, tailored]);
    let lib: ResumeLibrary = library;
    const d1 = createDraftVersion(lib, { parentVersionId: tailored.id, name: "Try 1", origin: "edited", file: storedFile("t1.pdf", "t1") }, at(8));
    lib = deepFreeze(renameVersion(deepFreeze(d1.library), d1.version.id, "Try 1 renamed", at(9)));
    lib = deepFreeze(discardDraft(lib, d1.version.id));
    lib = deepFreeze(restoreVersion(lib, upload.id, at(10)).library);
    lib = deepFreeze(libraryOf(selectForAutofill(lib, tailored.id)));
    expect(byId(lib, upload.id)).toEqual(snapshot[0]);
    expect(byId(lib, tailored.id)).toEqual(snapshot[1]);
  });

  it("versionHistory lists one root's versions oldest first", () => {
    const { library, upload, tailored } = withApprovedTailored();
    const other = addUploadedVersion(library, { name: "Other root", file: storedFile("o.pdf", "other-root") }, at(4));
    const restored = restoreVersion(deepFreeze(other.library), tailored.id, at(5));
    const history = versionHistory(deepFreeze(restored.library), upload.id).map((v) => v.id);
    expect(history).toEqual([upload.id, tailored.id, restored.version.id]);
    expect(history).not.toContain(other.version.id);
  });
});

describe("files: the bytes attached are the bytes of the selected version", () => {
  it("encodeFile → decodeFile round-trips name, type and bytes", async () => {
    const bytes = pdfBytes("roundtrip");
    const stored = await encodeFile(new File([bytes], "Jordan_Avery.pdf", { type: "application/pdf" }));
    expect(stored).toMatchObject({ fileName: "Jordan_Avery.pdf", mimeType: "application/pdf", size: bytes.length, dataBase64: toBase64(bytes) });
    const file = decodeFile(stored);
    expect(file.name).toBe("Jordan_Avery.pdf");
    expect(file.type).toBe("application/pdf");
    expect(file.size).toBe(bytes.length);
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(bytes);
  });

  it("round-trips arbitrary binary (all 256 byte values)", async () => {
    const bytes = Uint8Array.from({ length: 1024 }, (_, i) => i % 256);
    const stored = await encodeFile(new File([bytes], "bin.docx", { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }));
    expect(fromBase64(stored.dataBase64)).toEqual(bytes);
    expect(new Uint8Array(await decodeFile(stored).arrayBuffer())).toEqual(bytes);
  });

  it("the selected version decodes to its own bytes, not another version's", async () => {
    const { library, upload, tailored } = withApprovedTailored();
    for (const target of [upload, tailored]) {
      const lib = libraryOf(selectForAutofill(library, target.id));
      const chosen = byId(lib, lib.selectedForAutofillId!)!;
      const file = decodeFile(chosen.file);
      expect(file.name).toBe(target.file.fileName);
      expect(toBase64(new Uint8Array(await file.arrayBuffer()))).toBe(target.file.dataBase64);
    }
  });

  it("safeFileName strips path and reserved characters and keeps one extension", () => {
    for (const ext of ["pdf", ".pdf"]) {
      const name = safeFileName("Jordan Avery / Acme: Backend* <v2>?", ext);
      expect(name.endsWith(".pdf")).toBe(true);
      expect(name.endsWith("..pdf")).toBe(false);
      expect(name).not.toMatch(/[\\/:*?"<>|]/);
      expect(name.length).toBeGreaterThan(".pdf".length);
    }
    const blank = safeFileName("   ", "docx");
    expect(blank.endsWith(".docx")).toBe(true);
    expect(blank.length).toBeGreaterThan(".docx".length);
    expect(safeFileName("../../etc/passwd", "pdf")).not.toContain("/");
  });
});
