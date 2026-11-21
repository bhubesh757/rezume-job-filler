// Safety regressions: résumé and job-description text never reaches the console, and "Delete my data"
// covers the library. Modules are imported dynamically so each check reports on its own when a module is missing.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LIBRARY_STORAGE_KEY } from "../features/library/types.ts";
import { SENTINEL, at, deepFreeze, libraryOf, sentinelProfile, storedFile } from "./helpers.ts";

const METHODS = ["log", "info", "warn", "error", "debug", "trace", "table", "dir"] as const;
type Spy = ReturnType<typeof vi.spyOn>;
let spies: Spy[] = [];

beforeEach(() => { spies = METHODS.map((m) => vi.spyOn(console, m).mockImplementation(() => undefined)); });
afterEach(() => { spies.forEach((s) => s.mockRestore()); vi.unstubAllGlobals(); });

function consoleText(): string {
  return spies.flatMap((s) => s.mock.calls).map((args) => args.map((a: unknown) => {
    if (typeof a === "string") return a;
    if (a instanceof Error) return `${a.message}\n${a.stack ?? ""}`;
    try { return JSON.stringify(a); } catch { return String(a); }
  }).join(" ")).join("\n");
}

function expectNoSentinels() {
  const text = consoleText();
  for (const value of Object.values(SENTINEL)) expect(text, `console output contained "${value}"`).not.toContain(value);
  // The base64 of the résumé bytes must not be logged either.
  expect(text).not.toContain(storedFile("x", "safety").dataBase64.slice(0, 24));
}

describe("library functions do not log résumé or job text", () => {
  it("whole workflow, including failure paths, writes nothing sensitive to the console", async () => {
    const L = await import("../features/library/library.ts");
    const F = await import("../features/library/files.ts");
    const job = { title: "Platform engineer", company: "Zebra (fictional)", description: SENTINEL.jobDescription };
    const up = L.addUploadedVersion(deepFreeze(L.emptyLibrary()), { name: SENTINEL.name, file: storedFile(`${SENTINEL.name}.pdf`, "safety"), profile: sentinelProfile() }, at(1));
    L.addUploadedVersion(deepFreeze(up.library), { name: "dupe", file: storedFile("dupe.pdf", "safety") }, at(2));
    const draft = L.createDraftVersion(deepFreeze(up.library), { parentVersionId: up.version.id, name: SENTINEL.bullet, origin: "tailored", file: storedFile("t.pdf", "tailored-safety"), profile: sentinelProfile(), job, unsupportedClaims: [SENTINEL.claim] }, at(3));
    const lib = deepFreeze(draft.library);
    const attempts: Array<() => unknown> = [
      () => L.approveVersion(lib, draft.version.id, at(4)),          // blocked: unsupported claim
      () => L.selectForAutofill(lib, draft.version.id),              // blocked: draft
      () => L.renameVersion(lib, draft.version.id, "  ", at(4)),     // blocked: empty
      () => L.discardDraft(lib, up.version.id),                      // blocked: not a draft
      () => L.createDraftVersion(lib, { parentVersionId: "missing", name: SENTINEL.name, origin: "edited", file: storedFile("m.pdf", "m") }, at(4)),
    ];
    for (const attempt of attempts) expect(attempt).toThrow();
    const restored = L.restoreVersion(lib, up.version.id, at(5));
    const renamed = L.renameVersion(deepFreeze(restored.library), restored.version.id, `${SENTINEL.name} copy`, at(6));
    libraryOf(L.selectForAutofill(deepFreeze(renamed), up.version.id));
    for (const kind of ["use-uploaded", "use-app-version", "tailor-for-job"] as const) L.listChoices(renamed, kind);
    L.versionHistory(renamed, up.version.id);
    L.isAttachable(draft.version);
    L.discardDraft(lib, draft.version.id);
    const encoded = await F.encodeFile(new File([`%PDF-1.4\n${SENTINEL.fileText}\n`], `${SENTINEL.name}.pdf`, { type: "application/pdf" }));
    F.decodeFile(encoded);
    F.safeFileName(SENTINEL.name, "pdf");
    expectNoSentinels();
  });
});

describe("storage keys", () => {
  it("the library key is the agreed constant", () => {
    expect(LIBRARY_STORAGE_KEY).toBe("rezume.library.v1");
  });

  it("ALL_STORAGE_KEYS includes rezume.library.v1, so Delete my data removes the library", async () => {
    const { ALL_STORAGE_KEYS, deleteAllLocalData } = await import("../features/resume/storage.ts");
    expect(ALL_STORAGE_KEYS).toContain("rezume.library.v1");
    const remove = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("chrome", { storage: { local: { remove } } });
    expect(await deleteAllLocalData()).toBe(true);
    expect(remove.mock.calls[0][0]).toContain(LIBRARY_STORAGE_KEY);
  });

  it("keeps every pre-existing key (no regressions in Delete my data)", async () => {
    const { ALL_STORAGE_KEYS } = await import("../features/resume/storage.ts");
    for (const key of ["rezume.profile.v1", "rezume.tailored.v1", "rezume.connection.v1", "rezume.answers.v1", "rezume.autofill.settings.v1"]) expect(ALL_STORAGE_KEYS).toContain(key);
  });
});
