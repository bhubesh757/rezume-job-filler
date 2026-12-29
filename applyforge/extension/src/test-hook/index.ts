// Test hook (dist-test/engine.iife.js): defines window.ApplyForge per CONTRACTS.md for Playwright. approve()/submit()
// use the same ApprovalService + SubmitGuard as the extension, with an in-memory per-page key (no chrome APIs needed).
import type { CandidateProfile, DetectResult, FieldDescriptor, FilesInput, FillResult, Mapping, StepResult, SubmitResult, ValidationResult } from "../shared/types";
import { PageEngine } from "../core/PageEngine";
import { ApprovalService } from "../core/ApprovalService";
import { JsHmacSigner, randomBytes } from "../core/crypto";
import { MemoryStore } from "../core/storage";
import { SubmitGuard } from "../core/SubmitGuard";
import { DuplicateApplicationDetector } from "../core/DuplicateApplicationDetector";

export interface ApplyForgeHook {
  readonly version: string;
  detect(): DetectResult;
  analyze(): FieldDescriptor[];
  fill(mappings: Mapping[], files?: FilesInput): Promise<FillResult>;
  validate(): ValidationResult;
  nextStep(): Promise<StepResult>;
  approve(options?: { overrideDuplicate?: boolean; applicationId?: string }): string;
  submit(token: string | Promise<string>): Promise<SubmitResult>;
  mapLocal(fields: FieldDescriptor[], profile: CandidateProfile): Mapping[];
  /** Extras for debugging tests. */
  snapshot(): { fingerprint: string; valuesHash: string; jobUrl: string };
  setKillSwitch(on: boolean): void;
  markSubmitted(url?: string): Promise<void>;
}

export function createHook(doc: Document = document, opts: { confirmTimeoutMs?: number } = {}): ApplyForgeHook {
  const engine = new PageEngine({ doc });
  const approvals = new ApprovalService(new JsHmacSigner(randomBytes(32)), new MemoryStore());
  const duplicates = new DuplicateApplicationDetector(new MemoryStore());
  let kill = false;
  let counter = 0;
  const guard = new SubmitGuard({
    doc,
    adapter: () => engine.adapter(),
    snapshot: () => engine.snapshot(),
    verifier: approvals,
    duplicates,
    killSwitch: { isOn: async () => kill },
    onSubmitted: async ({ jobUrl }) => { await duplicates.markSubmitted(jobUrl); },
    confirmTimeoutMs: opts.confirmTimeoutMs ?? 8000,
  });
  return {
    version: "0.1.0",
    detect: () => engine.detect(),
    analyze: () => engine.analyze(),
    fill: (mappings, files) => engine.fill(mappings ?? [], files),
    validate: () => engine.validate(),
    nextStep: () => engine.nextStep(),
    approve: (o = {}) => {
      const snap = engine.snapshot();
      return approvals.issueSync(o.applicationId ?? `test-${++counter}`, snap.fingerprint, snap.valuesHash, Boolean(o.overrideDuplicate));
    },
    submit: async (token) => guard.submit(await token),
    mapLocal: (fields, profile) => engine.mapLocal(fields, profile),
    snapshot: () => engine.snapshot(),
    setKillSwitch: (on) => { kill = on; },
    markSubmitted: async (url) => { await duplicates.markSubmitted(url ?? doc.location.href); },
  };
}

declare global { interface Window { ApplyForge?: ApplyForgeHook } }

if (typeof window !== "undefined" && !(globalThis as { __AF_NO_AUTO_HOOK__?: boolean }).__AF_NO_AUTO_HOOK__) {
  window.ApplyForge = createHook(document);
}
