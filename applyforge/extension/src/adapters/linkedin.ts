// LinkedIn Easy Apply: a modal (.jobs-easy-apply-modal / role=dialog) with steps "Next" -> "Review" -> "Submit application".
import type { FieldKey } from "../shared/types";
import { findButton, isVisible, squash } from "../core/dom";
import { BaseAdapter, textOf, type Marker } from "./base";

export class LinkedInAdapter extends BaseAdapter {
  readonly platform = "linkedin" as const;
  override readonly fieldHints: Readonly<Record<string, FieldKey>> = {};

  protected readonly hosts = /(^|\.)linkedin\.com$/;
  protected readonly markers: readonly Marker[] = [
    [".jobs-easy-apply-modal, .jobs-easy-apply-content, [data-test-modal-id='easy-apply-modal']", 10],
    [".jobs-unified-top-card, .job-details-jobs-unified-top-card__job-title", 5],
  ];
  private modal(doc: Document): HTMLElement | null {
    const m = doc.querySelector<HTMLElement>(".jobs-easy-apply-modal, [data-test-modal-id='easy-apply-modal'], [role=dialog][aria-labelledby*='easy-apply'], .jobs-easy-apply-content");
    return m && isVisible(m) ? m : null;
  }
  override formRoot(doc: Document): ParentNode { return this.modal(doc) ?? doc; }
  override isApplicationForm(doc: Document): boolean { return Boolean(this.modal(doc)) && super.isApplicationForm(doc); }
  override jobInfo(doc: Document) {
    const info = super.jobInfo(doc);
    info.title = textOf(doc, ".job-details-jobs-unified-top-card__job-title, .jobs-unified-top-card__job-title, .top-card-layout__title") || info.title;
    info.company = textOf(doc, ".job-details-jobs-unified-top-card__company-name, .jobs-unified-top-card__company-name, .topcard__org-name-link") || info.company;
    info.description = textOf(doc, "#job-details, .jobs-description__content") || info.description;
    return info;
  }
  override nextButton(doc: Document): HTMLElement | null {
    const modal = this.modal(doc);
    if (!modal) return null;
    const btn = findButton(doc, /^(next|continue to next step|review( your application)?)$/i, modal);
    return btn && !/submit/i.test(squash(btn.textContent) + (btn.getAttribute("aria-label") ?? "")) ? btn : null;
  }
  override submitButton(doc: Document): HTMLElement | null {
    const modal = this.modal(doc);
    return modal ? findButton(doc, /^submit application$/i, modal) : null;
  }
  override confirmation(doc: Document): boolean {
    return /your application was sent|application submitted/i.test(squash(doc.body?.textContent)) || super.confirmation(doc);
  }
}
