// JobExtractor: job title / company / location / description from the page, via the owning adapter (JSON-LD fallback).
import type { JobInfo } from "../shared/types";
import type { CompanyAdapterRegistry } from "./CompanyAdapterRegistry";
import { squash } from "./dom";

export class JobExtractor {
  constructor(private readonly registry: CompanyAdapterRegistry) {}

  extract(url: string, doc: Document): JobInfo {
    const adapter = this.registry.resolve(url, doc);
    const info = adapter.jobInfo(doc);
    return {
      title: squash(info.title).slice(0, 300),
      company: squash(info.company).replace(/^(?:at|@)\s+/i, "").slice(0, 200),
      location: squash(info.location).slice(0, 200),
      description: info.description.slice(0, 20000),
      url,
    };
  }
}
