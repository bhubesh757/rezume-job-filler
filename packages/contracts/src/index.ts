export type Confidence = "high" | "medium" | "low";

export interface FactSource {
  id: string;
  sourceType: "user" | "import" | "generated";
  sourceLabel?: string;
  confidence: Confidence;
}

export interface ResumeBullet extends FactSource {
  text: string;
  sourceFactIds: string[];
}

export interface Experience {
  id: string;
  title: string;
  employer: string;
  location?: string;
  startDate?: string;
  endDate?: string;
  current?: boolean;
  bullets: ResumeBullet[];
}

export interface Education {
  id: string;
  institution: string;
  degree?: string;
  field?: string;
  startDate?: string;
  endDate?: string;
  details?: string;
}

export interface ResumeProfile {
  schemaVersion: 1;
  id: string;
  updatedAt: string;
  contact: {
    fullName: string;
    email?: string;
    phone?: string;
    location?: string;
    website?: string;
    links: Array<{ label: string; url: string }>;
  };
  headline?: string;
  summary?: ResumeBullet;
  skills: Array<FactSource & { id: string; name: string; category?: string }>;
  experience: Experience[];
  education: Education[];
  certifications: Array<FactSource & { id: string; name: string; issuer?: string; date?: string }>;
  projects: Array<FactSource & { id: string; name: string; details?: string; url?: string }>;
  customSections: Array<{ id: string; title: string; items: ResumeBullet[] }>;
}

export interface TailoringRequest {
  profile: ResumeProfile;
  jobDescription: string;
  jobTitle?: string;
}

export interface TailoringSuggestion {
  id: string;
  section: "headline" | "summary" | "skills" | "experience";
  targetId?: string;
  originalText: string;
  proposedText: string;
  sourceFactIds: string[];
  matchedRequirements: string[];
  rationale: string;
  confidence: Confidence;
  status: "needs_review" | "accepted" | "rejected" | "blocked";
  validationIssues: string[];
}

export interface TailoringResponse {
  requestId: string;
  suggestions: TailoringSuggestion[];
  limitations: string[];
}

export interface AtsComponent {
  id: "parseability" | "roleAlignment" | "evidenceStrength" | "completeness" | "consistencyReadability";
  label: string;
  score: number;
  maxScore: number;
  confidence: Confidence;
  explanation: string;
  evidence: string[];
  fixes: string[];
}

export interface AtsReport {
  overallScore?: number;
  confidence: Confidence;
  components: AtsComponent[];
  matchedRequirements: Array<{ phrase: string; evidence: string[]; matchType: "exact" | "synonym" | "semantic" }>;
  missingRequirements: string[];
  caveats: string[];
}

export interface FieldCandidate {
  fieldId: string;
  label: string;
  inputType: string;
  required: boolean;
  value: string;
  selected: boolean;
  confidence: number;
  reason: string;
}

export interface FieldDescriptor {
  id: string;
  label: string;
  inputType: string;
  required: boolean;
  autocomplete?: string;
  name?: string;
  placeholder?: string;
  options?: string[];
}

export interface FieldMappingRequest {
  fields: FieldDescriptor[];
  profile: ResumeProfile;
}

export interface FieldMappingResponse {
  candidates: FieldCandidate[];
  skipped: Array<{ fieldId: string; reason: string }>;
}

