// CompanyAdapterRegistry: picks the adapter that owns a page. Built-in adapters are scored (own host + weighted
// distinctive markers) and the highest score wins, so the order of the list never decides between two platforms.
// Adapters added with register() are checked first, in order; the generic adapter is the fallback.
import type { CompanyAdapter } from "../adapters/base";
import { DETECT_THRESHOLD } from "../adapters/base";
import { GenericAdapter, GreenhouseAdapter, IcimsAdapter, LeverAdapter, LinkedInAdapter, NaukriAdapter, WorkdayAdapter } from "../adapters";
import type { Platform } from "../shared/types";

export class CompanyAdapterRegistry {
  private readonly adapters: CompanyAdapter[];
  private readonly custom: CompanyAdapter[] = [];
  private readonly fallback: CompanyAdapter;

  constructor(adapters?: CompanyAdapter[], fallback: CompanyAdapter = new GenericAdapter()) {
    this.adapters = adapters ?? [new WorkdayAdapter(), new LeverAdapter(), new GreenhouseAdapter(), new IcimsAdapter(), new LinkedInAdapter(), new NaukriAdapter()];
    this.fallback = fallback;
  }

  /** A custom adapter: asked before the built-ins, and it owns any page its detect() accepts. */
  register(adapter: CompanyAdapter): void { this.custom.unshift(adapter); }

  resolve(url: string, doc: Document): CompanyAdapter {
    // An explicit marker on the page wins (used by synthetic replica forms and by sites that embed another ATS).
    const marked = doc.querySelector("meta[name='af-platform']")?.getAttribute("content")?.trim().toLowerCase();
    if (marked) { const hit = this.byPlatform(marked as Platform); if (hit) return hit; }
    for (const adapter of this.custom) {
      try { if (adapter.detect(url, doc)) return adapter; } catch { /* a broken detector never blocks the rest */ }
    }
    let best: { adapter: CompanyAdapter; score: number } | undefined;
    for (const adapter of this.adapters) {
      let score = 0;
      try { score = adapter.score ? adapter.score(url, doc) : adapter.detect(url, doc) ? DETECT_THRESHOLD : 0; } catch { score = 0; }
      if (score >= DETECT_THRESHOLD && (!best || score > best.score)) best = { adapter, score };
    }
    return best?.adapter ?? this.fallback;
  }

  byPlatform(platform: Platform): CompanyAdapter | undefined {
    if (platform === this.fallback.platform) return this.fallback;
    return this.custom.find((a) => a.platform === platform) ?? this.adapters.find((a) => a.platform === platform);
  }

  get platforms(): Platform[] { return [...this.custom.map((a) => a.platform), ...this.adapters.map((a) => a.platform), this.fallback.platform]; }
}
