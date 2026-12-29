// Lever (jobs.lever.co): one-page form with names like name, email, phone, org, urls[LinkedIn], cards[...] questions.
import type { FieldKey } from "../shared/types";
import { BaseAdapter, type Marker } from "./base";

export class LeverAdapter extends BaseAdapter {
  readonly platform = "lever" as const;
  override readonly fieldHints: Readonly<Record<string, FieldKey>> = {
    name: "full_name", email: "email", phone: "phone", org: "current_company", location: "current_location",
    resume: "resume_file", comments: "additional_info",
    "urls[linkedin]": "linkedin_url", "urls[github]": "github_url", "urls[portfolio]": "portfolio_url", "urls[other]": "portfolio_url", "urls[twitter]": "unknown",
  };
  protected override selectors = { title: ".posting-headline h2, .posting-header h2", company: ".main-header-logo img[alt], .posting-company", location: ".posting-categories .location, .sort-by-location", description: ".posting-page .section-wrapper, [data-qa='job-description']" };

  protected readonly hosts = /(^|\.)lever\.co$/;
  protected readonly markers: readonly Marker[] = [
    [".application-form .application-question", 6],
    ["input[name='urls[LinkedIn]'], input[name='urls[linkedin]'], input[name='urls[GitHub]'], input[name='urls[github]']", 6],
    [".posting-headline, .posting-categories", 5],
    ["form#application-form, form.application-form", 2],
  ];
  override jobInfo(doc: Document) {
    const info = super.jobInfo(doc);
    if (!info.company) info.company = doc.querySelector(".main-header-logo img")?.getAttribute("alt")?.trim() ?? "";
    return info;
  }
}
