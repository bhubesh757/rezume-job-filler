// SubmitGuard: the ONLY code that clicks a submit button. It needs a valid, unused approval token bound to this exact
// form (fingerprint) and these exact answers (values hash), no CAPTCHA on the page, no duplicate (unless the approval
// carried an explicit override), and the kill switch off. It clicks once, never retries, then waits for the
// platform's confirmation and reports verified true/false.
import type { CompanyAdapter } from "../adapters/base";
import type { SubmitResult } from "../shared/types";
import type { TokenVerifier } from "./ApprovalService";
import { isVisible, pause, pointerClick } from "./dom";

export interface PageSnapshot { fingerprint: string; valuesHash: string; jobUrl: string }

export interface SubmitGuardDeps {
  doc: Document;
  adapter: () => CompanyAdapter;
  snapshot: () => PageSnapshot;
  verifier: TokenVerifier;
  duplicates: { isDuplicate(url: string): Promise<boolean> };
  killSwitch: { isOn(): Promise<boolean> };
  /** Called after the click (e.g. to record the submission). Errors here never cause a retry. */
  onSubmitted?: (info: { jobUrl: string; verified: boolean; applicationId: string }) => Promise<void> | void;
  confirmTimeoutMs?: number;
  pollMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export class SubmitGuard {
  private inFlight = false;
  constructor(private readonly deps: SubmitGuardDeps) {}

  async submit(token: string): Promise<SubmitResult> {
    const refuse = (reason: string): SubmitResult => ({ submitted: false, verified: false, reason });
    if (this.inFlight) return refuse("a submission is already in progress");
    this.inFlight = true;
    try {
      const { doc, verifier } = this.deps;
      if (await this.deps.killSwitch.isOn()) return refuse("kill switch is on: submitting is disabled");
      if (typeof token !== "string" || !token) return refuse("no approval token: approve this application first");
      const adapter = this.deps.adapter();
      if (adapter.captchaPresent(doc)) return refuse("a CAPTCHA is on the page: complete it yourself; it is never solved automatically");
      const snap = this.deps.snapshot();
      const expected = { fp: snap.fingerprint, vh: snap.valuesHash };
      const checked = await verifier.verify(token, expected);
      if (!checked.ok) return refuse(checked.reason);
      if (!checked.claims.ovr && (await this.deps.duplicates.isDuplicate(snap.jobUrl))) return refuse("duplicate: you already applied to this job; confirm the duplicate warning to approve anyway");
      const button = adapter.submitButton(doc);
      if (!button) return refuse("no submit button found on this step");
      if (!isVisible(button) || (button as HTMLButtonElement).disabled || button.getAttribute("aria-disabled") === "true") return refuse("the submit button is hidden or disabled");
      const form = (button as HTMLButtonElement).form ?? button.closest("form");
      if (form && typeof form.checkValidity === "function" && !form.checkValidity()) return refuse("the form has empty required or invalid fields; fix them first");
      // Re-check right before the click: nothing may change between verify and consume.
      const again = this.deps.snapshot();
      if (again.fingerprint !== snap.fingerprint || again.valuesHash !== snap.valuesHash) return refuse("the form changed while checking; approve again");
      const consumed = await verifier.consume(token, expected);
      if (!consumed.ok) return refuse(consumed.reason);

      button.scrollIntoView?.({ block: "center" });
      pointerClick(button, { allowSubmit: true }); // the single, intentional submit click
      const verified = await this.waitForConfirmation(adapter);
      try { await this.deps.onSubmitted?.({ jobUrl: snap.jobUrl, verified, applicationId: consumed.claims.aid }); } catch { /* recording failures never re-submit */ }
      return { submitted: true, verified, reason: verified ? "submitted and confirmed by the page" : "submitted, but no confirmation appeared; check the page (not retried)" };
    } finally {
      this.inFlight = false;
    }
  }

  private async waitForConfirmation(adapter: CompanyAdapter): Promise<boolean> {
    const sleep = this.deps.sleep ?? pause;
    const timeout = this.deps.confirmTimeoutMs ?? 10000;
    const poll = this.deps.pollMs ?? 250;
    for (let waited = 0; waited <= timeout; waited += poll) {
      try { if (adapter.confirmation(this.deps.doc)) return true; } catch { /* page navigating */ }
      await sleep(poll);
    }
    return false;
  }
}
