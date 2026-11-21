// Résumé choices (acceptance area 1): tailor (option A), uploaded (option B), edited/tailored (option C),
// drafts, approval, naming and restore. Pure library operations, synthetic files only.
import { describe, expect, it } from "vitest";
import {
  addUploadedVersion, approveVersion, createDraftVersion, discardDraft, emptyLibrary, fileKind, isAttachable, listChoices,
  renameVersion, restoreVersion, selectForAutofill, updateDraft, versionHistory,
} from "./library.ts";
import type { ResumeLibrary, ResumeVersion, StoredResumeFile } from "./types.ts";
import { qaProfile } from "../../__regression__/qa-data.ts";

const file = (tag: string, fileName = "Riley_Quinn_Resume.pdf", mimeType = "application/pdf"): StoredResumeFile =>
  ({ fileName, mimeType, size: tag.length, dataBase64: btoa(`%PDF synthetic ${tag}`) });
const at = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, n));

function upload(lib: ResumeLibrary, name: string, tag: string, n: number) {
  return addUploadedVersion(lib, { name, file: file(tag, `${tag}.pdf`) }, at(n));
}

describe("option B: uploaded originals", () => {
  it("a blank name falls back to the file name", () => {
    const { version } = addUploadedVersion(emptyLibrary(), { name: "   ", file: file("a", "Riley_Quinn.pdf") }, at(1));
    expect(version.name).toBe("Riley_Quinn.pdf");
  });

  it("two different files with the same name are both kept", () => {
    const first = upload(emptyLibrary(), "Resume", "one", 1);
    const second = addUploadedVersion(first.library, { name: "Resume", file: file("two", "one.pdf") }, at(2));
    expect(second.duplicate).toBe(false);
    expect(second.library.versions).toHaveLength(2);
  });

  it("a stored profile is a copy, so later changes to the input do not leak in", () => {
    const profile = qaProfile();
    const { version } = addUploadedVersion(emptyLibrary(), { name: "Resume", file: file("p"), profile }, at(1));
    profile.contact.fullName = "Changed Later";
    expect(version.profile?.contact.fullName).toBe("Riley Ann Quinn");
  });

  it("listChoices for option B shows uploads only, with name, file name, kind and status", () => {
    let lib = upload(emptyLibrary(), "Platform resume", "b1", 1).library;
    lib = upload(lib, "Data resume", "b2", 2).library;
    const tailored = createDraftVersion(lib, { parentVersionId: lib.versions[0].id, name: "Tailored", origin: "tailored", file: file("t") }, at(3));
    const rows = listChoices(tailored.library, "use-uploaded");
    expect(rows.map((r) => r.name)).toEqual(["Data resume", "Platform resume"]);
    expect(rows.every((r) => r.origin === "uploaded" && r.status === "approved")).toBe(true);
    expect(rows[0].file.fileName).toBe("b2.pdf");
    expect(fileKind(rows[0].file)).toBe("PDF");
  });

  it("listing choices never mutates the library", () => {
    const lib = upload(emptyLibrary(), "Resume", "m", 1).library;
    const before = structuredClone(lib);
    listChoices(lib, "use-uploaded");
    listChoices(lib, "use-app-version");
    listChoices(lib, "tailor-for-job");
    expect(lib).toEqual(before);
  });
});

describe("option A: tailor for this job, and skip tailoring", () => {
  it("a draft created without a name is called '<parent> (draft)'", () => {
    const up = upload(emptyLibrary(), "Base resume", "a1", 1);
    const { version } = createDraftVersion(up.library, { parentVersionId: up.version.id, name: "  ", origin: "tailored", file: file("a2") }, at(2));
    expect(version.name).toBe("Base resume (draft)");
  });

  it("a draft links to its parent and job and keeps the original root", () => {
    const up = upload(emptyLibrary(), "Base resume", "a3", 1);
    const job = { title: "Platform Engineer", company: "Acme Example", url: "https://jobs.example.test/1" };
    const { version } = createDraftVersion(up.library, { parentVersionId: up.version.id, name: "For Acme", origin: "tailored", file: file("a4"), job }, at(2));
    expect(version).toMatchObject({ rootId: up.version.id, parentVersionId: up.version.id, status: "draft", origin: "tailored", job });
  });

  it("the draft's job is a copy, not the caller's object", () => {
    const up = upload(emptyLibrary(), "Base", "a5", 1);
    const job = { title: "Engineer" };
    const { version } = createDraftVersion(up.library, { parentVersionId: up.version.id, name: "D", origin: "tailored", file: file("a6"), job }, at(2));
    job.title = "Changed";
    expect(version.job?.title).toBe("Engineer");
  });

  it("a draft cannot be attached or selected until it is approved", () => {
    const up = upload(emptyLibrary(), "Base", "a7", 1);
    const { library, version } = createDraftVersion(up.library, { parentVersionId: up.version.id, name: "D", origin: "tailored", file: file("a8") }, at(2));
    expect(isAttachable(version)).toBe(false);
    expect(() => selectForAutofill(library, version.id)).toThrow("Approve this draft before using it in an application.");
  });

  it("the draft's own content can be updated while it is a draft", () => {
    const up = upload(emptyLibrary(), "Base", "a9", 1);
    const draft = createDraftVersion(up.library, { parentVersionId: up.version.id, name: "D", origin: "tailored", file: file("b0") }, at(2));
    const updated = updateDraft(draft.library, draft.version.id, { file: file("b1") }, at(3));
    const v = updated.versions.find((x) => x.id === draft.version.id)!;
    expect(v.file.dataBase64).toBe(file("b1").dataBase64);
    expect(v.updatedAt).toBe(at(3).toISOString());
  });

  it("approved versions and uploads cannot be changed in place", () => {
    const up = upload(emptyLibrary(), "Base", "c1", 1);
    expect(() => updateDraft(up.library, up.version.id, { file: file("c2") })).toThrow("Only drafts can be changed.");
  });

  it("approval is blocked until unsupported claims are cleared, then succeeds", () => {
    const up = upload(emptyLibrary(), "Base", "c3", 1);
    const draft = createDraftVersion(up.library, { parentVersionId: up.version.id, name: "D", origin: "tailored", file: file("c4"), unsupportedClaims: ["Led 400 people"] }, at(2));
    expect(() => approveVersion(draft.library, draft.version.id)).toThrow("Resolve every unsupported statement");
    const cleared = updateDraft(draft.library, draft.version.id, { unsupportedClaims: [] }, at(3));
    const approved = approveVersion(cleared, draft.version.id, at(4));
    expect(approved.versions.find((v) => v.id === draft.version.id)).toMatchObject({ status: "approved", updatedAt: at(4).toISOString() });
  });

  it("approving something that is already approved is refused", () => {
    const up = upload(emptyLibrary(), "Base", "c5", 1);
    expect(() => approveVersion(up.library, up.version.id)).toThrow("Only drafts can be approved.");
  });

  it("discarding a draft leaves the original and the approved versions in the history", () => {
    const up = upload(emptyLibrary(), "Base", "d1", 1);
    const d1 = createDraftVersion(up.library, { parentVersionId: up.version.id, name: "D1", origin: "tailored", file: file("d2") }, at(2));
    const d2 = createDraftVersion(d1.library, { parentVersionId: up.version.id, name: "D2", origin: "tailored", file: file("d3") }, at(3));
    const after = discardDraft(d2.library, d1.version.id);
    expect(versionHistory(after, up.version.id).map((v) => v.name)).toEqual(["Base", "D2"]);
  });

  it("discarding a draft keeps a selection made on another version", () => {
    const up = upload(emptyLibrary(), "Base", "d4", 1);
    const d = createDraftVersion(up.library, { parentVersionId: up.version.id, name: "D", origin: "tailored", file: file("d5") }, at(2));
    const selected = selectForAutofill(d.library, up.version.id);
    expect(discardDraft(selected, d.version.id).selectedForAutofillId).toBe(up.version.id);
  });

  it("an upload can never be discarded", () => {
    const up = upload(emptyLibrary(), "Base", "d6", 1);
    expect(() => discardDraft(up.library, up.version.id)).toThrow("Originals and approved versions are kept.");
  });

  it("restoring an old version starts a new draft and copies its details", () => {
    const up = upload(emptyLibrary(), "Base", "e1", 1);
    const job = { title: "Platform Engineer", company: "Acme" };
    const tailored = createDraftVersion(up.library, { parentVersionId: up.version.id, name: "Acme", origin: "tailored", file: file("e2"), job, unsupportedClaims: [] }, at(2));
    const approved = approveVersion(tailored.library, tailored.version.id, at(3));
    const restored = restoreVersion(approved, tailored.version.id, at(4));
    expect(restored.version).toMatchObject({ name: "Acme (restored)", status: "draft", origin: "tailored", rootId: up.version.id, parentVersionId: tailored.version.id });
    expect(restored.version.job).toEqual(job);
    expect(restored.version.job).not.toBe(tailored.version.job);
  });

  it("restoring an upload gives an edited draft, not an upload", () => {
    const up = upload(emptyLibrary(), "Base", "e3", 1);
    const { version } = restoreVersion(up.library, up.version.id, at(2));
    expect(version).toMatchObject({ origin: "edited", status: "draft", name: "Base (restored)" });
  });
});

describe("naming", () => {
  it("a long name is stored as typed (no silent truncation)", () => {
    const up = upload(emptyLibrary(), "Base", "n1", 1);
    const long = `Riley Ann Quinn - Platform Engineering - ${"Senior Staff ".repeat(12)}`.trim();
    const renamed = renameVersion(up.library, up.version.id, long, at(2));
    expect(renamed.versions[0].name).toBe(long);
    expect(renamed.versions[0].name.length).toBeGreaterThan(120);
  });

  it("two versions may share a name; their identities stay separate", () => {
    const a = upload(emptyLibrary(), "Resume", "n2", 1);
    const b = upload(a.library, "Other", "n3", 2);
    const renamed = renameVersion(b.library, b.version.id, "Resume", at(3));
    const names = renamed.versions.map((v) => v.name);
    expect(names).toEqual(["Resume", "Resume"]);
    expect(new Set(renamed.versions.map((v) => v.id)).size).toBe(2);
  });

  it.each([["   "], [""], ["\n\t"]])("a blank name %j is refused", (name) => {
    const up = upload(emptyLibrary(), "Base", "n4", 1);
    expect(() => renameVersion(up.library, up.version.id, name)).toThrow("Give the version a name.");
  });

  it("renaming an unknown version is refused", () => {
    expect(() => renameVersion(emptyLibrary(), "missing", "x")).toThrow("no longer exists");
  });

  it("renaming keeps the file bytes and the creation time", () => {
    const up = upload(emptyLibrary(), "Base", "n5", 1);
    const renamed = renameVersion(up.library, up.version.id, "Renamed", at(9)).versions[0];
    expect(renamed.file).toEqual(up.version.file);
    expect(renamed.createdAt).toBe(up.version.createdAt);
    expect(renamed.updatedAt).toBe(at(9).toISOString());
  });
});

describe("option C: exact version, history, and choices", () => {
  it("option C lists tailored and edited versions only, newest first", () => {
    const up = upload(emptyLibrary(), "Base", "f1", 1);
    const t = createDraftVersion(up.library, { parentVersionId: up.version.id, name: "Tailored", origin: "tailored", file: file("f2") }, at(2));
    const e = createDraftVersion(t.library, { parentVersionId: up.version.id, name: "Edited", origin: "edited", file: file("f3") }, at(3));
    expect(listChoices(e.library, "use-app-version").map((v) => v.name)).toEqual(["Edited", "Tailored"]);
  });

  it("option C does not offer a tailored version as an uploaded choice", () => {
    const up = upload(emptyLibrary(), "Base", "f4", 1);
    const t = createDraftVersion(up.library, { parentVersionId: up.version.id, name: "Tailored", origin: "tailored", file: file("f5") }, at(2));
    expect(listChoices(t.library, "use-uploaded").map((v) => v.name)).toEqual(["Base"]);
  });

  it("the exact bytes of the chosen version are the ones selected", () => {
    const up = upload(emptyLibrary(), "Base", "f6", 1);
    const t = createDraftVersion(up.library, { parentVersionId: up.version.id, name: "Tailored", origin: "tailored", file: file("f7") }, at(2));
    const approved = approveVersion(t.library, t.version.id, at(3));
    const selected = selectForAutofill(approved, t.version.id);
    const chosen = selected.versions.find((v) => v.id === selectForAutofill(approved, t.version.id).selectedForAutofillId)!;
    expect(chosen.file.dataBase64).toBe(file("f7").dataBase64);
    expect(selected.selectedForAutofillId).toBe(t.version.id);
  });

  it("history for a root shows the original and each derived version, oldest first, with nothing else", () => {
    const a = upload(emptyLibrary(), "A", "g1", 1);
    const b = upload(a.library, "B", "g2", 2);
    const d = createDraftVersion(b.library, { parentVersionId: a.version.id, name: "A2", origin: "tailored", file: file("g3") }, at(3));
    expect(versionHistory(d.library, a.version.id).map((v) => v.name)).toEqual(["A", "A2"]);
    expect(versionHistory(d.library, "no-such-root")).toEqual([]);
  });

  it("selecting a version that does not exist is refused", () => {
    expect(() => selectForAutofill(emptyLibrary(), "nope")).toThrow("no longer exists");
  });

  it("clearing the selection keeps every version", () => {
    const up = upload(emptyLibrary(), "Base", "g4", 1);
    const selected = selectForAutofill(up.library, up.version.id);
    const cleared = selectForAutofill(selected, undefined);
    expect(cleared.selectedForAutofillId).toBeUndefined();
    expect(cleared.versions).toHaveLength(1);
  });
});

describe("attachability", () => {
  const version = (overrides: Partial<ResumeVersion>): ResumeVersion => ({
    id: "v", rootId: "v", name: "V", origin: "uploaded", status: "approved", createdAt: at(0).toISOString(), updatedAt: at(0).toISOString(), file: file("x"), ...overrides,
  });

  it.each([
    [{ origin: "uploaded", status: "approved" }, true],
    [{ origin: "uploaded", status: "archived" }, false],
    [{ origin: "tailored", status: "approved" }, true],
    [{ origin: "edited", status: "approved" }, true],
    [{ origin: "tailored", status: "draft" }, false],
    [{ origin: "edited", status: "draft" }, false],
    [{ origin: "tailored", status: "archived" }, false],
  ] as Array<[Partial<ResumeVersion>, boolean]>)("%j attachable: %s", (overrides, attachable) => {
    expect(isAttachable(version(overrides))).toBe(attachable);
  });
});

describe("fileKind", () => {
  it.each([
    ["Resume.pdf", "application/pdf", "PDF"],
    ["RESUME.PDF", "", "PDF"],
    ["Cover.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "DOCX"],
    ["notes.txt", "text/plain", "TXT"],
    ["photo.png", "image/png", "File"],
    ["archive", "application/octet-stream", "File"],
  ])("%j (%j) is labelled %j", (fileName, mimeType, kind) => {
    expect(fileKind({ fileName, mimeType, size: 1, dataBase64: "" })).toBe(kind);
  });
});
