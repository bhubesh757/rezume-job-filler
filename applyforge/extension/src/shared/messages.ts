// Message protocol between side panel, background service worker and content script.
import type { Application, CandidateProfile, DetectResult, FieldDescriptor, FieldKey, FileSpec, FilesInput, FillResult, Mapping, MatchResult, StepResult, SubmitResult, ValidationResult } from "./types";
import type { ExpectedState, VerifyResult } from "../core/ApprovalService";
import type { PageSnapshot } from "../core/SubmitGuard";

/** Side panel -> background. */
export type PanelRequest =
  | { type: "health" }
  | { type: "detect" }
  | { type: "analyze" }
  | { type: "map" }
  | { type: "answers"; jobId: string | null; questions: AnswerQuestion[] }
  | { type: "fill"; mappings: Mapping[]; resume?: FileSpec; cover?: FileSpec }
  | { type: "validate" }
  | { type: "next" }
  | { type: "review" }
  | { type: "approveAndSubmit"; applicationId?: string; overrideDuplicate: boolean; job: { url: string; title: string; company: string; platform: string } }
  | { type: "applications" }
  | { type: "tailor"; jobId: string }
  | { type: "coverLetter"; jobId: string }
  | { type: "learned.clear" }
  | { type: "undo" }
  | { type: "account.delete" }
  | { type: "settings.get" }
  | { type: "settings.set"; settings: Partial<Settings> }
  | { type: "auth.login"; email: string; password: string }
  | { type: "auth.logout" }
  | { type: "profile.import"; profile: CandidateProfile }
  | { type: "profile.get" }
  | { type: "resume.set"; file: FileSpec | null }
  | { type: "resume.name" };

export interface Settings { backendUrl: string; killSwitch: boolean; signedInAs: string | null }

/** A free-text question the side panel asks the backend to draft (POST /v1/answers). `key` is the mapped key. */
export interface AnswerQuestion { field_id: string; label: string; maxlength: number | null; key: FieldKey }
export interface GeneratedAnswer { field_id: string; text: string; confidence: number; needs_review: boolean; grounding: string[] }
/** offline = the backend could not be reached (or you are signed out): nothing was drafted. */
export interface AnswersResponse { answers: GeneratedAnswer[]; offline: boolean }

export interface HealthState { online: boolean; checkedAt: number }
export interface MapResponse { fields: FieldDescriptor[]; mappings: Mapping[]; mode: "backend" | "offline"; templateHit: boolean }
export interface DetectResponse { detect: DetectResult; match: MatchResult | null; jobId: string | null }
export interface ReviewState { captcha: boolean; duplicate: boolean; validation: ValidationResult; fingerprint: string }

/** Background -> content script. */
export type ContentRequest =
  | { type: "af:detect" }
  | { type: "af:analyze" }
  | { type: "af:fill"; mappings: Mapping[]; files: FilesInput }
  | { type: "af:validate" }
  | { type: "af:undo" }
  | { type: "af:next" }
  | { type: "af:snapshot" }
  | { type: "af:captcha" }
  | { type: "af:submit"; token: string };

/** Content script -> background (SubmitGuard's remote dependencies). */
export type ContentToBackground =
  | { type: "af:approval.verify"; token: string; expected: ExpectedState }
  | { type: "af:approval.consume"; token: string; expected: ExpectedState }
  | { type: "af:duplicate.check"; url: string }
  | { type: "af:kill.get" };

export type Reply<T> = { ok: true; data: T } | { ok: false; error: string };

export type ContentReplies = {
  "af:detect": DetectResult;
  "af:analyze": FieldDescriptor[];
  "af:fill": FillResult;
  "af:undo": number;
  "af:validate": ValidationResult;
  "af:next": StepResult;
  "af:snapshot": PageSnapshot;
  "af:captcha": boolean;
  "af:submit": SubmitResult;
};

export type { VerifyResult, Application };
