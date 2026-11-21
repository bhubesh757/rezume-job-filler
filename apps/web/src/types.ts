import type { ResumeProfile, TailoringSuggestion } from "@rezume/contracts";

export type { ResumeProfile, TailoringSuggestion };
export interface User { id: string; email: string; name: string }
export interface AccountConfig {
  signedIn: boolean; user: User | null; available?: boolean; reason?: string;
  methods: { email: boolean; accessToken: boolean; oauth: Array<{ id: string; label: string }> };
}
export interface ResumeSummary {
  id: string; label: string; version: number; tailoredFrom: string | null; jobTitle: string | null; jobCompany: string | null; jobUrl: string | null;
  archivedAt: string | null; createdAt: string; updatedAt: string; skills: number;
}
export interface ResumeFull extends ResumeSummary { profile: ResumeProfile }
export interface Answer { id: string; question: string; answer: string; updatedAt?: string }
export type Outcome = "heard_back" | "interviewing" | "offer" | "rejected" | "no_response";
export const OUTCOME_LABEL: Record<Outcome, string> = { heard_back: "Heard back", interviewing: "Interviewing", offer: "Offer", rejected: "Not selected", no_response: "No response" };
export interface Application {
  id: string; url: string; title: string; company: string; status: "in_progress" | "submitted"; outcome: Outcome | null; notes: string | null;
  filledCount: number; resumeName: string | null; startedAt: string; submittedAt: string | null; updatedAt: string;
}
export interface JobSource { kind: "greenhouse" | "lever" | "ashby"; slug: string; fetchedAt: string | null; ok: boolean | null; message: string | null; refreshing: boolean }
export interface JobPrefs { roles: string[]; locations: string[]; remoteOk: boolean; feedResumeId: string | null }
export interface FeedJob {
  id: string; title: string; company: string; location: string; url: string; postedAt: string | null; source: string; mark: "saved" | "hidden" | null;
  score: number; matched: string[]; roleMatch: boolean; locationMatch: boolean; snippet: string;
}
export interface Feed { jobs: FeedJob[]; total: number; usingResume: boolean; sources: JobSource[] }
