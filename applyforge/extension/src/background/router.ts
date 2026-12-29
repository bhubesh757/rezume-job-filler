// BackgroundRouter: handles side panel requests (detect, map, fill, review, approve & submit, tracker, settings) and the
// content script's SubmitGuard questions (verify / consume approval token, duplicate check, kill switch).
import type { AnswersResponse, ContentToBackground, DetectResponse, MapResponse, PanelRequest, Reply, ReviewState } from "../shared/messages";
import type { CandidateProfile, FileSpec, FilesInput, Mapping, Platform, SubmitResult } from "../shared/types";
import { isSensitiveKey } from "../shared/types";
import { ApiError, isOffline, type ApiClient } from "../core/ApiClient";
import type { ApprovalService } from "../core/ApprovalService";
import type { ApplicationTracker } from "../core/ApplicationTracker";
import type { DuplicateApplicationDetector } from "../core/DuplicateApplicationDetector";
import { CompanyAdapterRegistry } from "../core/CompanyAdapterRegistry";
import { FieldClassifier } from "../core/FieldClassifier";
import { LocalFieldMapper, needsReview } from "../core/LocalFieldMapper";
import type { LearnedAnswers } from "../core/LearnedAnswers";
import type { HealthMonitor } from "./health";
import type { SettingsStore } from "./settings";
import type { TabBridge } from "./tabs";

export interface RouterDeps {
  api: ApiClient;
  approvals: ApprovalService;
  tracker: ApplicationTracker;
  duplicates: DuplicateApplicationDetector;
  settings: SettingsStore;
  tabs: TabBridge;
  health: HealthMonitor;
  registry?: CompanyAdapterRegistry;
  mapper?: LocalFieldMapper;
  learned?: LearnedAnswers;
  now?: () => number;
}

export interface Sender { id?: string; tab?: { id?: number } }

/** Backend mappings are re-checked locally: a sensitive key is never filled unless the user's explicit answer. */
export function enforceMappingRules(mappings: Mapping[]): Mapping[] {
  return mappings.map((m) => {
    const out: Mapping = { ...m };
    if (isSensitiveKey(out.key) && out.source !== "explicit") { out.value = null; out.source = "none"; out.confidence = 0; out.reason = "sensitive question: never guessed; answer it yourself"; }
    out.needs_review = out.needs_review || needsReview(out);
    return out;
  });
}

export function validateProfile(p: unknown): CandidateProfile {
  if (!p || typeof p !== "object" || Array.isArray(p)) throw new Error("Profile must be a JSON object.");
  const o = p as Record<string, unknown>;
  for (const k of ["full_name", "email"]) if (typeof o[k] !== "string") throw new Error(`Profile needs a "${k}" string.`);
  const arr = (k: string) => (Array.isArray(o[k]) ? (o[k] as unknown[]).map(String) : []);
  const str = (k: string) => (typeof o[k] === "string" ? (o[k] as string) : "");
  const num = (k: string) => (typeof o[k] === "number" && Number.isFinite(o[k]) ? (o[k] as number) : null);
  const explicit = o.explicit_answers && typeof o.explicit_answers === "object" ? Object.fromEntries(Object.entries(o.explicit_answers as Record<string, unknown>).filter(([k, v]) => isSensitiveKey(k) && typeof v === "string")) : {};
  return {
    full_name: str("full_name"), first_name: str("first_name"), last_name: str("last_name"), email: str("email"), phone: str("phone"),
    current_location: str("current_location"), city: str("city"), country: str("country"), preferred_locations: arr("preferred_locations"),
    linkedin_url: str("linkedin_url"), github_url: str("github_url"), portfolio_url: str("portfolio_url"), current_company: str("current_company"),
    current_title: str("current_title"), total_experience_years: num("total_experience_years") ?? 0, skills: arr("skills"), target_roles: arr("target_roles"),
    education: Array.isArray(o.education) ? (o.education as Array<Record<string, unknown>>).map((e) => ({ degree: String(e?.degree ?? ""), school: String(e?.school ?? ""), graduation_year: (e?.graduation_year as number | string | null) ?? null })) : [],
    current_ctc_lpa: num("current_ctc_lpa"), expected_ctc_lpa: o.expected_ctc_lpa === null || o.expected_ctc_lpa === undefined ? null : String(o.expected_ctc_lpa),
    notice_period_days: num("notice_period_days"), willing_to_relocate: typeof o.willing_to_relocate === "boolean" ? o.willing_to_relocate : null,
    summary: str("summary"), explicit_answers: explicit,
  };
}

export class BackgroundRouter {
  private readonly registry: CompanyAdapterRegistry;
  private readonly mapper: LocalFieldMapper;
  private readonly now: () => number;
  private platformByTab = new Map<number, Platform>();

  constructor(private readonly d: RouterDeps) {
    this.registry = d.registry ?? new CompanyAdapterRegistry();
    this.mapper = d.mapper ?? new LocalFieldMapper();
    this.now = d.now ?? (() => Date.now());
  }

  async handlePanel(msg: PanelRequest): Promise<Reply<unknown>> {
    try { return { ok: true, data: await this.panel(msg) }; } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
  }

  private async panel(msg: PanelRequest): Promise<unknown> {
    const { tabs, settings, api } = this.d;
    switch (msg.type) {
      case "health": return this.d.health.check();
      case "settings.get": return settings.get();
      case "settings.set": return settings.set(msg.settings);
      case "auth.login": {
        const t = await api.login(msg.email, msg.password);
        await settings.setToken(t.access_token, msg.email);
        return settings.get();
      }
      case "auth.logout": {
        try { if (await settings.token()) await api.logout(); } catch { /* offline or expired: still sign out here */ }
        await settings.setToken(null, null);
        return settings.get();
      }
      case "profile.import": {
        const profile = validateProfile(msg.profile);
        await settings.setProfile(profile);
        try { if (await settings.token()) await api.putProfile(profile); } catch { /* saved locally; synced later */ }
        return profile;
      }
      case "profile.get": {
        const local = await settings.profile();
        if (local) return local;
        try { return await api.getProfile(); } catch { return null; }
      }
      case "resume.set": await settings.setResume(msg.file); return true;
      case "resume.name": return (await settings.resume())?.name ?? null;
      case "applications": return this.d.tracker.list();
      case "detect": return this.detect();
      case "analyze": { const tab = await tabs.activeTab(); return tabs.send(tab.id, { type: "af:analyze" }); }
      case "map": {
        const res = await this.map();
        return this.d.learned ? { ...res, mappings: await this.d.learned.apply(res.fields, res.mappings) } : res;
      }
      case "tailor": return api.tailor(msg.jobId);
      case "coverLetter": return api.coverLetter(msg.jobId);
      case "learned.clear": await this.d.learned?.clear(); return true;
      case "answers": return this.answers(msg);
      case "fill": return this.fill(msg.mappings, msg.resume, msg.cover);
      case "validate": { const tab = await tabs.activeTab(); return tabs.send(tab.id, { type: "af:validate" }); }
      case "next": { const tab = await tabs.activeTab(); return tabs.send(tab.id, { type: "af:next" }); }
      case "review": return this.review();
      case "undo": { const tab = await tabs.activeTab(); return tabs.send(tab.id, { type: "af:undo" }); }
      case "account.delete": {
        await api.deleteAccount();
        await settings.wipe();
        await this.d.learned?.clear();
        return settings.get();
      }
      case "approveAndSubmit": return this.approveAndSubmit(msg);
      default: throw new Error("unknown request");
    }
  }

  private async detect(): Promise<DetectResponse> {
    const tab = await this.d.tabs.activeTab();
    const detect = await this.d.tabs.send(tab.id, { type: "af:detect" });
    this.platformByTab.set(tab.id, detect.platform);
    let match = null;
    let jobId: string | null = null;
    if (detect.isJobPage) {
      try {
        const job = await this.d.api.createJob({ ...detect.job, platform: detect.platform });
        jobId = job.job_id;
        match = await this.d.api.match(job.job_id);
      } catch { /* offline or signed out: no score */ }
    }
    return { detect, match, jobId };
  }

  private async map(): Promise<MapResponse> {
    const tab = await this.d.tabs.activeTab();
    const fields = await this.d.tabs.send(tab.id, { type: "af:analyze" });
    let platform = this.platformByTab.get(tab.id);
    if (!platform) { platform = (await this.d.tabs.send(tab.id, { type: "af:detect" })).platform; this.platformByTab.set(tab.id, platform); }
    try {
      const res = await this.d.api.mapForm(platform, tab.url, fields);
      return { fields, mappings: enforceMappingRules(res.mappings), mode: "backend", templateHit: res.template_hit };
    } catch (e) {
      if (!isOffline(e) && !(e instanceof ApiError && (e.status === 401 || e.status === 403))) throw e;
      const profile = await this.d.settings.profile();
      // A 401/403 means the backend answered: the session is missing or expired (it lasts an hour).
      if (!profile) throw new Error(isOffline(e)
        ? "The backend is offline and no local profile is saved. Import your profile JSON in Settings."
        : "You are signed out. Sign in under Settings, then try again.");
      const hints = this.registry.byPlatform(platform)?.fieldHints ?? {};
      return { fields, mappings: enforceMappingRules(this.mapper.map(fields, profile, hints)), mode: "offline", templateHit: false };
    }
  }

  /** Drafts free-text answers on the backend. A question whose key or label is sensitive never leaves the extension. */
  private async answers(msg: Extract<PanelRequest, { type: "answers" }>): Promise<AnswersResponse> {
    const classifier = new FieldClassifier();
    const safe = msg.questions.filter((q) => !isSensitiveKey(q.key) && !isSensitiveKey(classifier.classify({
      field_id: q.field_id, label: q.label, name: "", html_type: "textarea", required: false, options: [], maxlength: q.maxlength, placeholder: "", section: "",
    }).key)).slice(0, 50);
    if (!safe.length) return { answers: [], offline: false };
    try {
      const res = await this.d.api.answers(safe.map((q) => ({ field_id: q.field_id, label: q.label.slice(0, 2000), maxlength: q.maxlength })), msg.jobId ?? undefined);
      const asked = new Set(safe.map((q) => q.field_id));
      return { answers: res.answers.filter((a) => asked.has(a.field_id)), offline: false };
    } catch (e) {
      if (isOffline(e) || (e instanceof ApiError && (e.status === 401 || e.status === 403))) return { answers: [], offline: true };
      throw e;
    }
  }

  private async fill(mappings: Mapping[], override?: FileSpec, cover?: FileSpec) {
    const tab = await this.d.tabs.activeTab();
    if (this.d.learned) await this.d.learned.learn(await this.d.tabs.send(tab.id, { type: "af:analyze" }), mappings);
    const files: FilesInput = {};
    const resume = override ?? (await this.d.settings.resume());
    if (resume) for (const m of mappings) if (m.key === "resume_file") files[m.field_id] = resume;
    if (cover) for (const m of mappings) if (m.key === "cover_letter_file") files[m.field_id] = cover;
    return this.d.tabs.send(tab.id, { type: "af:fill", mappings: enforceMappingRules(mappings), files });
  }

  private async review(): Promise<ReviewState> {
    const tab = await this.d.tabs.activeTab();
    const snap = await this.d.tabs.send(tab.id, { type: "af:snapshot" });
    const [captcha, validation, duplicate] = await Promise.all([
      this.d.tabs.send(tab.id, { type: "af:captcha" }),
      this.d.tabs.send(tab.id, { type: "af:validate" }),
      this.d.duplicates.isDuplicate(snap.jobUrl),
    ]);
    return { captcha, duplicate, validation, fingerprint: snap.fingerprint };
  }

  private async approveAndSubmit(msg: Extract<PanelRequest, { type: "approveAndSubmit" }>): Promise<SubmitResult & { applicationId?: string; duplicate?: boolean }> {
    const { tabs, settings, duplicates, tracker, approvals } = this.d;
    if ((await settings.get()).killSwitch) return { submitted: false, verified: false, reason: "kill switch is on: submitting is disabled" };
    const tab = await tabs.activeTab();
    const snap = await tabs.send(tab.id, { type: "af:snapshot" });
    if (await tabs.send(tab.id, { type: "af:captcha" })) return { submitted: false, verified: false, reason: "a CAPTCHA is on the page: complete it yourself first" };
    const validation = await tabs.send(tab.id, { type: "af:validate" });
    if (!validation.ok) return { submitted: false, verified: false, reason: `fix ${validation.issues.filter((i) => i.severity === "error").length} issue(s) first` };
    if (!msg.overrideDuplicate && (await duplicates.isDuplicate(snap.jobUrl))) return { submitted: false, verified: false, reason: "duplicate", duplicate: true };

    let applicationId = msg.applicationId;
    if (!applicationId) {
      const created = await tracker.create({
        job_url: snap.jobUrl, company: msg.job.company, title: msg.job.title, platform: msg.job.platform, form_fingerprint: snap.fingerprint,
        status: "approved", approved_at: new Date(this.now()).toISOString(), ...(msg.overrideDuplicate ? { override_duplicate: true } : {}),
      });
      if (!created.ok) return { submitted: false, verified: false, reason: "duplicate", duplicate: true };
      applicationId = created.application.id;
    }
    const token = await approvals.issue(applicationId, snap.fingerprint, snap.valuesHash, msg.overrideDuplicate);
    const result = await tabs.send(tab.id, { type: "af:submit", token });
    try {
      if (result.submitted) {
        await duplicates.markSubmitted(snap.jobUrl);
        await tracker.setStatus(applicationId, result.verified ? "submitted" : "unverified");
      } else await tracker.setStatus(applicationId, "filled");
    } catch { /* tracking never re-submits */ }
    return { ...result, applicationId };
  }

  /** Content script questions. Only our own content scripts (sender.id === extension id, from a tab) are answered. */
  async handleContent(msg: ContentToBackground, sender: Sender, extensionId: string): Promise<unknown> {
    if (sender.id !== extensionId || !sender.tab) throw new Error("not allowed");
    switch (msg.type) {
      case "af:approval.verify": return this.d.approvals.verify(msg.token, msg.expected);
      case "af:approval.consume": return this.d.approvals.consume(msg.token, msg.expected);
      case "af:duplicate.check": return this.d.duplicates.isDuplicate(msg.url);
      case "af:kill.get": return (await this.d.settings.get()).killSwitch;
      default: throw new Error("unknown request");
    }
  }
}
