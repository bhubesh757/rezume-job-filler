// Greenhouse boards (boards.greenhouse.io, job-boards.greenhouse.io, embedded #grnhse_app). Ids like first_name, job_application[...].
import type { FieldKey } from "../shared/types";
import { BaseAdapter, type Marker } from "./base";

export class GreenhouseAdapter extends BaseAdapter {
  readonly platform = "greenhouse" as const;
  override readonly fieldHints: Readonly<Record<string, FieldKey>> = {
    first_name: "first_name", last_name: "last_name", email: "email", phone: "phone",
    "job_application[first_name]": "first_name", "job_application[last_name]": "last_name",
    "job_application[email]": "email", "job_application[phone]": "phone",
    resume: "resume_file", resume_text: "resume_file", cover_letter: "cover_letter_file", cover_letter_text: "cover_letter_text",
    "job_application[location]": "current_location", candidate_location: "current_location", auto_complete_input: "current_location",
    linkedin_profile: "linkedin_url", website: "portfolio_url", github: "github_url",
  };
  protected override selectors = { title: ".app-title, .job__title h1, #header h1", company: ".company-name, .job__company", location: ".location, .job__location", description: "#content, .job__description" };

  protected readonly hosts = /(^|\.)greenhouse\.io$/;
  // "form#application_form" is a generic id many career sites use: it only adds to Greenhouse's own markers.
  protected readonly markers: readonly Marker[] = [
    ["#grnhse_app, #grnhse_iframe, iframe[src*='greenhouse.io/embed']", 10],
    ["[name^='job_application[']", 10],
    ["script[src*='boards.greenhouse.io'], link[href*='greenhouse.io']", 5],
    ["form#application_form", 2],
  ];
}
