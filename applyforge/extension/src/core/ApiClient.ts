// ApiClient: typed calls to the ApplyForge backend (/v1, JSON, Bearer token from chrome.storage.session), 8 s timeout.
// Network failures and timeouts raise OfflineError so callers fall back to rules-only mapping.
import type { Application, ApplicationStatus, CandidateProfile, FieldDescriptor, Mapping, MatchResult, ValidationResult } from "../shared/types";

export const DEFAULT_BASE_URL = "http://localhost:8000";
export const API_TIMEOUT_MS = 8000;

export interface TailorEdit { section: string; before: string; after: string; reason: string }
export interface TailorResult { summary: string; skills: string[]; missing: string[]; resume_text: string; issues: string[]; edits: TailorEdit[] }
export interface CoverLetterResult { text: string; needs_review: boolean; issues: string[] }

export class ApiError extends Error {
  constructor(readonly status: number, readonly detail: unknown, readonly body: unknown = undefined) {
    super(`API ${status}: ${typeof detail === "string" ? detail : JSON.stringify(detail)}`);
    this.name = "ApiError";
  }
}
export class OfflineError extends Error {
  constructor(message = "backend unreachable") { super(message); this.name = "OfflineError"; }
}
export const isOffline = (e: unknown): boolean => e instanceof OfflineError;

export interface ApiClientDeps {
  baseUrl: () => Promise<string> | string;
  token: () => Promise<string | undefined> | string | undefined;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export interface JobCreate { url: string; title: string; company: string; location: string; description: string; platform: string }
export interface ApplicationCreate { job_url: string; company: string; title: string; platform: string; form_fingerprint: string; status: ApplicationStatus; approved_at: string | null; override_duplicate?: boolean }

export class ApiClient {
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  constructor(private readonly deps: ApiClientDeps) {
    this.fetchImpl = deps.fetchImpl ?? ((...args) => globalThis.fetch(...args));
    this.timeoutMs = deps.timeoutMs ?? API_TIMEOUT_MS;
  }

  async request<T>(method: string, path: string, body?: unknown, auth = true, timeoutMs = this.timeoutMs): Promise<T> {
    const base = String(await this.deps.baseUrl()).replace(/\/+$/, "");
    const headers: Record<string, string> = { Accept: "application/json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (auth) { const t = await this.deps.token(); if (t) headers.Authorization = `Bearer ${t}`; }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res: Response;
    try {
      res = await this.fetchImpl(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: controller.signal });
    } catch (e) {
      throw new OfflineError(controller.signal.aborted ? `backend did not answer within ${timeoutMs / 1000} s` : `backend unreachable: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      clearTimeout(timer);
    }
    const text = await res.text();
    let data: unknown = undefined;
    if (text) { try { data = JSON.parse(text); } catch { data = text; } }
    if (!res.ok) throw new ApiError(res.status, (data as { detail?: unknown } | undefined)?.detail ?? data ?? res.statusText, data);
    return data as T;
  }

  // A model reply can take longer than the usual 8 s; the backend gives up on the model after 20 s.
  tailor(jobId: string) { return this.request<TailorResult>("POST", "/v1/tailor", { job_id: jobId }, true, 30_000); }
  coverLetter(jobId: string) { return this.request<CoverLetterResult>("POST", "/v1/cover-letter", { job_id: jobId }, true, 30_000); }

  logout() { return this.request<void>("POST", "/v1/auth/logout"); }
  deleteAccount() { return this.request<void>("DELETE", "/v1/account"); }

  ready(): Promise<unknown> { return this.request("GET", "/readyz", undefined, false); }
  login(email: string, password: string) { return this.request<{ access_token: string; token_type: string; expires_in: number }>("POST", "/v1/auth/token", { email, password }, false); }
  getProfile() { return this.request<CandidateProfile>("GET", "/v1/profile"); }
  putProfile(p: CandidateProfile) { return this.request<CandidateProfile>("PUT", "/v1/profile", p); }
  createJob(job: JobCreate) { return this.request<{ job_id: string; job_url_hash: string; cached: boolean }>("POST", "/v1/jobs", job); }
  match(jobId: string) { return this.request<MatchResult>("POST", "/v1/match", { job_id: jobId }); }
  mapForm(platform: string, url: string, fields: FieldDescriptor[]) { return this.request<{ mappings: Mapping[]; template_hit: boolean }>("POST", "/v1/forms/map", { platform, url, fields }); }
  answers(questions: Array<{ field_id: string; label: string; maxlength: number | null }>, jobId?: string) {
    return this.request<{ answers: Array<{ field_id: string; text: string; confidence: number; needs_review: boolean; grounding: string[] }> }>("POST", "/v1/answers", { job_id: jobId, questions });
  }
  validate(fields: FieldDescriptor[], values: Record<string, unknown>) { return this.request<ValidationResult>("POST", "/v1/validate", { fields, values }); }
  createApplication(a: ApplicationCreate) { return this.request<Application>("POST", "/v1/applications", a); }
  listApplications(status?: ApplicationStatus) { return this.request<Application[]>("GET", `/v1/applications${status ? `?status=${encodeURIComponent(status)}` : ""}`); }
  patchApplication(id: string, status: ApplicationStatus) { return this.request<Application>("PATCH", `/v1/applications/${encodeURIComponent(id)}`, { status }); }
}
