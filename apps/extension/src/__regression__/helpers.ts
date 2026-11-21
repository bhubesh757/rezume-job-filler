// Shared test data for the regression suite. Everything here is fictional.
import type { ResumeProfile } from "@rezume/contracts";
import type { ResumeLibrary, StoredResumeFile } from "../features/library/types.ts";

/** Strings that must never show up in logs or in the built extension bundle. */
export const SENTINEL = {
  name: "Quorra Vexley-Sentinel",
  email: "quorra.sentinel.rjf@example.test",
  bullet: "RJF-SENTINEL-BULLET shipped the zebra-lattice ledger",
  jobDescription: "RJF-SENTINEL-JD Platform engineer for the zebra-lattice ledger team",
  claim: "RJF-SENTINEL-CLAIM led a team of 400",
  fileText: "RJF-SENTINEL-FILE resume body text",
} as const;

export function sentinelProfile(): ResumeProfile {
  return {
    schemaVersion: 1, id: "profile-sentinel", updatedAt: "2026-11-01T00:00:00.000Z",
    contact: { fullName: SENTINEL.name, email: SENTINEL.email, links: [] },
    headline: "Backend engineer",
    summary: { id: "s1", text: `${SENTINEL.bullet} (summary)`, sourceType: "user", confidence: "high", sourceFactIds: [] },
    skills: [{ id: "k1", name: "TypeScript", sourceType: "user", confidence: "high" }],
    experience: [{ id: "e1", title: "Engineer", employer: "Example Co", bullets: [{ id: "b1", text: SENTINEL.bullet, sourceType: "user", confidence: "high", sourceFactIds: [] }] }],
    education: [], certifications: [], projects: [], customSections: [],
  };
}

export const toBase64 = (bytes: Uint8Array) => btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(""));
export const fromBase64 = (data: string) => Uint8Array.from(atob(data), (c) => c.charCodeAt(0));

/** A small fake PDF whose bytes differ by `tag`. */
export function pdfBytes(tag: string): Uint8Array<ArrayBuffer> {
  return new Uint8Array(new TextEncoder().encode(`%PDF-1.4\n% ${SENTINEL.fileText} ${tag}\n%%EOF\n`));
}

export function storedFile(fileName: string, tag: string, mimeType = "application/pdf"): StoredResumeFile {
  const bytes = pdfBytes(tag);
  return { fileName, mimeType, size: bytes.length, dataBase64: toBase64(bytes) };
}

/** Fixed, strictly increasing clock values. */
export const at = (minute: number) => new Date(Date.UTC(2026, 10, 21, 9, minute, 0));

/** Recursively freezes a value so any in-place mutation by the code under test throws. */
export function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value as object)) deepFreeze((value as Record<string, unknown>)[key]);
  }
  return value;
}

export const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** selectForAutofill may return the library itself or `{ library }`; accept both. */
export function libraryOf(result: unknown): ResumeLibrary {
  const r = result as ResumeLibrary | { library: ResumeLibrary };
  return "versions" in r ? r : r.library;
}
