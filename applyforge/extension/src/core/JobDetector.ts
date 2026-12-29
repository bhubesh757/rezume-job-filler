// JobDetector: which platform owns the page, whether it is a job page, and whether an application form is showing.
import type { DetectResult } from "../shared/types";
import type { CompanyAdapterRegistry } from "./CompanyAdapterRegistry";
import type { JobExtractor } from "./JobExtractor";
import { jsonLdJob } from "../adapters/base";
import { visibleText } from "./dom";

const JOB_WORDS = /\b(apply( now| for this job)?|job description|responsibilities|requirements|qualifications|we are hiring|about the role|years of experience|job (type|id))\b/i;

export class JobDetector {
  constructor(private readonly registry: CompanyAdapterRegistry, private readonly extractor: JobExtractor) {}

  detect(url: string, doc: Document): DetectResult {
    const adapter = this.registry.resolve(url, doc);
    const job = this.extractor.extract(url, doc);
    const isApplicationForm = safe(() => adapter.isApplicationForm(doc));
    const hasLd = Boolean(jsonLdJob(doc));
    const text = visibleText(doc).slice(0, 20000);
    const isJobPage = isApplicationForm || hasLd || (adapter.platform !== "generic" && Boolean(job.title)) || (Boolean(job.title) && JOB_WORDS.test(text));
    return { platform: adapter.platform, isJobPage, isApplicationForm, job };
  }
}

function safe(fn: () => boolean): boolean { try { return fn(); } catch { return false; } }
