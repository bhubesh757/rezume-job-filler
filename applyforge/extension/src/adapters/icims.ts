// iCIMS (*.icims.com): career portal pages, usually the form lives in #iCIMS_Content or an iframe "icims_content_iframe".
import type { FieldKey } from "../shared/types";
import { BaseAdapter, type Marker } from "./base";

export class IcimsAdapter extends BaseAdapter {
  readonly platform = "icims" as const;
  override readonly fieldHints: Readonly<Record<string, FieldKey>> = {
    "firstname": "first_name", "lastname": "last_name", "email": "email", "phonenumber": "phone",
    "addresscity": "city", "addresscountry": "country", "resumeupload": "resume_file",
  };
  protected override selectors = { title: ".iCIMS_Header h1, h1.iCIMS_Header, .iCIMS_JobHeaderTitle", location: ".iCIMS_JobHeaderData, .header .left", description: ".iCIMS_JobContent, .iCIMS_InfoMsg_Job" };

  /** The portal frames its form: work inside #icims_content_iframe when it is same-origin. */
  override formRoot(doc: Document): ParentNode {
    const frame = doc.querySelector<HTMLIFrameElement>("iframe#icims_content_iframe, iframe[name='icims_content_iframe']");
    try { const inner = frame?.contentDocument; if (inner?.body) return inner; } catch { /* cross-origin: its own content script handles it */ }
    return doc;
  }

  protected readonly hosts = /(^|\.)icims\.com$/;
  protected readonly markers: readonly Marker[] = [
    [".iCIMS_MainWrapper, #iCIMS_Content, iframe#icims_content_iframe, iframe[name='icims_content_iframe']", 10],
    ["[class*='iCIMS_']", 5],
  ];
}
