// Workday (*.myworkdayjobs.com): multi-step wizard driven by data-automation-id; Next = bottom-navigation-next-button.
import type { FieldKey } from "../shared/types";
import { isVisible, queryAllDeep } from "../core/dom";
import { BaseAdapter, textOf, type Marker } from "./base";

const usable = (el: HTMLElement | null): HTMLElement | null => (el && isVisible(el) && !(el as HTMLButtonElement).disabled && el.getAttribute("aria-disabled") !== "true" ? el : null);

export class WorkdayAdapter extends BaseAdapter {
  readonly platform = "workday" as const;
  override readonly fieldHints: Readonly<Record<string, FieldKey>> = {
    "legalnamesection_firstname": "first_name", "legalnamesection_lastname": "last_name",
    "addresssection_city": "city", "addresssection_countryregion": "country", "countrydropdown": "country",
    "phone-number": "phone", "phonenumber": "phone", "email": "email",
    "file-upload-input-ref": "resume_file", "linkedinquestion": "linkedin_url", "linkedin": "linkedin_url",
    "jobtitle": "current_title", "company": "current_company", "school": "education_school", "degree": "education_degree",
    "source--source": "how_did_you_hear", "sourceprompt": "how_did_you_hear",
  };

  protected readonly hosts = /(^|\.)(myworkdayjobs|myworkday|workday)\.com$/;
  protected readonly markers: readonly Marker[] = [
    ["[data-automation-id='applyFlowPage'], [data-automation-id='bottom-navigation-next-button'], [data-automation-id^='legalNameSection']", 10],
    ["[data-automation-id='jobPostingHeader']", 10],
  ];
  override jobInfo(doc: Document) {
    const info = super.jobInfo(doc);
    info.title = textOf(doc, "[data-automation-id='jobPostingHeader']") || info.title;
    info.location = textOf(doc, "[data-automation-id='locations'] dd, [data-automation-id='locations']") || info.location;
    info.description = textOf(doc, "[data-automation-id='jobPostingDescription']") || info.description;
    return info;
  }
  override isApplicationForm(doc: Document): boolean {
    return Boolean(doc.querySelector("[data-automation-id='applyFlowPage'], [data-automation-id^='formField'], [data-automation-id='bottom-navigation-next-button']")) || super.isApplicationForm(doc);
  }
  override nextButton(doc: Document): HTMLElement | null {
    const btn = queryAllDeep<HTMLElement>("[data-automation-id='bottom-navigation-next-button'], [data-automation-id='pageFooterNextButton']", doc)[0] ?? null;
    if (btn && /submit/i.test(btn.textContent ?? "")) return null; // on the review page Workday's next button reads "Submit"
    return usable(btn) ?? super.nextButton(doc);
  }
  override submitButton(doc: Document): HTMLElement | null {
    const explicit = queryAllDeep<HTMLElement>("[data-automation-id='bottom-navigation-submit-button']", doc)[0] ?? null;
    if (usable(explicit)) return explicit;
    const next = queryAllDeep<HTMLElement>("[data-automation-id='bottom-navigation-next-button']", doc)[0] ?? null;
    if (next && /submit/i.test(next.textContent ?? "")) return usable(next);
    return super.submitButton(doc);
  }
  override confirmation(doc: Document): boolean {
    return Boolean(doc.querySelector("[data-automation-id='applicationSubmittedConfirmation'], [data-automation-id='congratulationsPopup']")) || super.confirmation(doc);
  }
}
