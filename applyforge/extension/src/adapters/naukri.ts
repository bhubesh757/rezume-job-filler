// Naukri (naukri.com): job page with an apply button; employer questionnaires ask CTC (LPA), notice period, experience.
import type { FieldKey } from "../shared/types";
import { BaseAdapter, textOf, type Marker } from "./base";

export class NaukriAdapter extends BaseAdapter {
  readonly platform = "naukri" as const;
  override readonly fieldHints: Readonly<Record<string, FieldKey>> = {
    currentctc: "current_ctc_lpa", expectedctc: "expected_ctc_lpa", noticeperiod: "notice_period_days",
    totalexperience: "total_experience_years", currentlocation: "current_location",
  };
  protected override selectors = { title: ".jd-header-title, h1.styles_jd-header-title__rZwM1, [class*='jd-header-title']", company: ".jd-header-comp-name a, [class*='jd-header-comp-name'] a", location: ".location a, [class*='jhc__location'] a", description: ".job-desc, [class*='job-desc']" };

  protected readonly hosts = /(^|\.)naukri\.com$/;
  protected readonly markers: readonly Marker[] = [
    [".chatbot_DrawerContentWrapper", 10],
    ["[class*='jd-header-title']", 5],
    ["[class*='jd-header-comp-name'], .suggestor-input, [id^='sugDrp_']", 2],
  ];
  override jobInfo(doc: Document) {
    const info = super.jobInfo(doc);
    info.company = info.company || textOf(doc, "[class*='jd-header-comp-name']");
    return info;
  }
  override confirmation(doc: Document): boolean {
    return /applied (successfully|to)|you have successfully applied/i.test(doc.body?.textContent ?? "") || super.confirmation(doc);
  }
}
