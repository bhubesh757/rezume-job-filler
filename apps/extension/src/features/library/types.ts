// Shared contract for the resume library and résumé attachment (owned by the integrator).
// Agents import from here; change it only through the integrator so all slices stay in step.
import type { AtsReport, ResumeProfile } from "@rezume/contracts";

/** Where a stored résumé version came from. */
export type ResumeOrigin =
  | "uploaded"   // a file the user imported; bytes kept exactly as uploaded
  | "tailored"   // produced by the tailoring flow for a specific job
  | "edited";    // edited in this app (not tied to a job)

/** Drafts are never attached automatically; approved versions are immutable once approved. */
export type VersionStatus = "draft" | "approved" | "archived";

/** The exact bytes that will be attached to an application's file input. */
export interface StoredResumeFile {
  fileName: string;          // e.g. "Jordan_Avery_Acme_Backend.pdf"
  mimeType: string;          // application/pdf | application/vnd.openxmlformats-officedocument.wordprocessingml.document | text/plain
  size: number;              // bytes
  dataBase64: string;        // file content, base64 (no data: prefix)
}

export interface ResumeJobContext {
  title?: string;
  company?: string;
  url?: string;
  /** Kept locally so the version can be re-checked; never logged or sent unless the user runs an AI/ATS action. */
  description?: string;
}

export interface ResumeVersion {
  id: string;
  /** Groups an original upload with every version derived from it. Equals `id` for an original upload. */
  rootId: string;
  /** The version this one was derived from (undefined for an original upload). */
  parentVersionId?: string;
  name: string;              // user-assigned display name
  origin: ResumeOrigin;
  status: VersionStatus;
  createdAt: string;         // ISO
  updatedAt: string;         // ISO
  file: StoredResumeFile;
  /** Structured content (imported or tailored). Optional for uploads that could not be parsed. */
  profile?: ResumeProfile;
  job?: ResumeJobContext;
  ats?: { checkedAt: string; report: AtsReport };
  /** Unsupported statements flagged during tailoring; must be empty before approval unless the user supplied evidence. */
  unsupportedClaims?: string[];
}

export interface ResumeLibrary {
  schemaVersion: 1;
  versions: ResumeVersion[];
  /** The version the user last chose for autofill. */
  selectedForAutofillId?: string;
}

/** chrome.storage.local key for the library (also listed in storage.ts ALL_STORAGE_KEYS). */
export const LIBRARY_STORAGE_KEY = "rezume.library.v1";

/** The three choices shown in the autofill résumé selector. */
export type ResumeChoiceKind =
  | "tailor-for-job"     // Option 1: create/tailor for this job (tailoring optional)
  | "use-uploaded"       // Option 2: an original upload, used as-is
  | "use-app-version";   // Option 3: a version tailored/edited in this app, used as-is

export interface ResumeChooserProps {
  /** Current base profile from the Resume tab. */
  profile: ResumeProfile;
  /** Job description known so far (may be empty; the chooser can read the page or let the user paste). */
  jobDescription?: string;
  /** Called whenever the selection changes. `undefined` = nothing selected. Only approved versions, or
   *  uploads, may be passed; drafts must be approved first. */
  onSelect(version: ResumeVersion | undefined): void;
  selectedId?: string;
}

// ---------- page messages for attaching a file (content script <-> panel, via background) ----------

/** A file input found on the page (returned in the RJF_SCAN_PAGE response as `fileFields`). */
export interface FileFieldDescriptor {
  id: string;                // same id space as scanned fields ("rjf-N")
  label: string;
  accept?: string;
  multiple: boolean;
  required: boolean;
  /** Label/name/accept suggest this is the résumé/CV input (vs. cover letter, transcript, portfolio). */
  looksLikeResume: boolean;
  /** Names of files already attached (by the user or the site). */
  currentFiles: string[];
}

/** Panel -> background: { type: "RJF_ATTACH_RESUME_ACTIVE_TAB", fieldId, file } ; background -> page: "RJF_ATTACH_RESUME". */
export interface AttachResumeRequest { fieldId: string; file: Pick<StoredResumeFile, "fileName" | "mimeType" | "dataBase64"> }
export interface AttachResumeResult {
  ok: boolean;
  /** Filename the page now shows / holds, when verified. */
  attachedName?: string;
  /** Why it failed, written for the user ("This site blocks programmatic uploads — attach the file yourself."). */
  reason?: string;
  /** true when the user must attach manually (site rejected or could not verify). */
  manual?: boolean;
}
