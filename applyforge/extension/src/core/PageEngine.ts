// PageEngine: the facade the content script and the test hook share. Wires detector, analyzer, classifier, mapper,
// autofill and validation for one document. It can move to the next step of a multi-step form but never submits;
// submitting is SubmitGuard's job alone.
import type { CandidateProfile, DetectResult, FieldDescriptor, FilesInput, FillResult, Mapping, StepResult, ValidationResult } from "../shared/types";
import type { CompanyAdapter } from "../adapters/base";
import { CompanyAdapterRegistry } from "./CompanyAdapterRegistry";
import { JobExtractor } from "./JobExtractor";
import { JobDetector } from "./JobDetector";
import { FormAnalyzer, formFingerprint, valuesHash } from "./FormAnalyzer";
import { FieldClassifier } from "./FieldClassifier";
import { LocalFieldMapper } from "./LocalFieldMapper";
import { AutofillEngine, type AutofillOptions } from "./AutofillEngine";
import { ValidationEngine } from "./ValidationEngine";
import { isSubmitLike, pause, pointerClick } from "./dom";
import type { PageSnapshot } from "./SubmitGuard";

export interface PageEngineDeps {
  doc?: Document;
  url?: () => string;
  registry?: CompanyAdapterRegistry;
  classifier?: FieldClassifier;
  autofill?: AutofillOptions;
  stepWaitMs?: number;
}

export class PageEngine {
  readonly doc: Document;
  readonly registry: CompanyAdapterRegistry;
  readonly analyzer: FormAnalyzer;
  readonly classifier: FieldClassifier;
  readonly mapper: LocalFieldMapper;
  readonly autofill: AutofillEngine;
  readonly validation = new ValidationEngine();
  private readonly detector: JobDetector;
  private readonly url: () => string;
  private readonly stepWaitMs: number;
  private step = 0;

  constructor(deps: PageEngineDeps = {}) {
    this.doc = deps.doc ?? document;
    this.url = deps.url ?? (() => this.doc.location?.href ?? "");
    this.registry = deps.registry ?? new CompanyAdapterRegistry();
    this.classifier = deps.classifier ?? new FieldClassifier();
    this.mapper = new LocalFieldMapper(this.classifier);
    this.analyzer = new FormAnalyzer(this.doc);
    this.autofill = new AutofillEngine(this.analyzer, undefined, deps.autofill);
    this.detector = new JobDetector(this.registry, new JobExtractor(this.registry));
    this.stepWaitMs = deps.stepWaitMs ?? 5000;
  }

  adapter(): CompanyAdapter { return this.registry.resolve(this.url(), this.doc); }
  detect(): DetectResult { return this.detector.detect(this.url(), this.doc); }
  analyze(): FieldDescriptor[] { return this.analyzer.analyze(this.adapter()).map((f) => ({ ...f.descriptor, options: [...f.descriptor.options] })); }
  fill(mappings: Mapping[], files?: FilesInput): Promise<FillResult> {
    if (!this.analyzer.fields().length) this.analyze();
    return this.autofill.fill(mappings, files ?? {});
  }
  undo(): number { return this.autofill.undo(); }
  validate(): ValidationResult { return this.validation.validate(this.analyzer.analyze(this.adapter())); }
  mapLocal(fields: FieldDescriptor[], profile: CandidateProfile): Mapping[] { return this.mapper.map(fields, profile, this.adapter().fieldHints); }

  /** Structure fingerprint + values hash of the current step (what an approval is bound to). */
  snapshot(): PageSnapshot {
    const fields = this.analyzer.analyze(this.adapter());
    return { fingerprint: formFingerprint(fields, this.url()), valuesHash: valuesHash(fields), jobUrl: this.url() };
  }

  /** Clicks the adapter's Next / Continue control (never a submit control) and waits for the step to change. */
  async nextStep(): Promise<StepResult> {
    const adapter = this.adapter();
    const button = adapter.nextButton(this.doc);
    if (!button || isSubmitLike(button) || button === adapter.submitButton(this.doc)) return { moved: false, step: this.step };
    const before = this.snapshot().fingerprint;
    try { pointerClick(button); } catch { return { moved: false, step: this.step }; }
    for (let waited = 0; waited <= this.stepWaitMs; waited += 100) {
      await pause(100);
      if (this.snapshot().fingerprint !== before) { this.step += 1; return { moved: true, step: this.step }; }
    }
    return { moved: false, step: this.step };
  }

  get currentStep(): number { return this.step; }
}
