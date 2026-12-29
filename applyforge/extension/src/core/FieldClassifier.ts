// FieldClassifier: maps a FieldDescriptor to a canonical FieldKey with a confidence. Rules mirror the backend's:
// adapter hints (Workday data-automation-id, Greenhouse ids, Lever names) > label > name/id > placeholder.
// Order matters: sensitive and specific questions come before generic ones ("Expected CTC" before "CTC", "Company name" before "name").
import type { FieldDescriptor, FieldKey } from "../shared/types";
import { squash } from "./dom";

export interface Classification { key: FieldKey; confidence: number; reason: string }

type Rule = readonly [FieldKey, RegExp];

/** "Phone country code", "Country / dialling code", "ISD code", name "phoneNumber-country" - but not "Mobile number (include country code)". */
export const COUNTRY_CODE = /^(?!.*\b(includ\w*|with|plus)\b[^a-z]*(the )?(country|dial|isd)).*(\b(country|dial(l?ing)?|calling|isd|std)\b[\s/]*(dial(l?ing)? )?code\b|\bcountry (code|dial)\b|\bphone( number)? country\b|\bdial(l?ing)? prefix\b)/i;

export const RULES: readonly Rule[] = [
  ["privacy_consent", /privacy (policy|notice|statement)|consent to (the )?(processing|collection|storage|use)|\bgdpr\b|data (protection|processing)|i (agree|consent) to|terms (and|&) conditions|by (checking|submitting|ticking)/i],
  ["legal_declaration", /hereby (declare|certify|confirm|affirm)|i (certify|declare|attest|affirm)|(information|details|statements?) (provided|given|above|in this application) (is|are) (true|accurate|correct|complete)|\bdeclaration\b|under penalty/i],
  ["age_over_18", /\b(18|eighteen)\b.*\b(years?|age|older)\b|over (the age of )?18|at least 18|legal (working )?age|of legal age/i],
  ["criminal_record", /convicted|criminal|felony|misdemeanou?r|offen[cs]e|background check/i],
  ["veteran_status", /veteran|military (service|status)|armed forces|protected veteran/i],
  ["disability_status", /disabilit|handicap|differently[- ]abled|\bpwd\b|impairment/i],
  ["race_ethnicity", /\brace\b|ethnic|hispanic|latin[oa]x?\b|racial/i],
  ["gender", /\bgender\b|\bsex\b|pronouns?|sexual orientation/i],
  ["requires_sponsorship", /sponsor|\bh-?1b\b|visa (status|support|sponsorship|requirement)|require (a )?(work )?visa/i],
  ["work_authorization", /(legally )?(authori[sz]ed|eligible|permitted|entitled) to work|work (authori[sz]ation|permit|eligibility|rights?)|right to work|employment eligibility/i],
  ["notice_period_days", /notice period|serving notice|how soon can you join|joining time|days? to join|notice \(?(in )?days/i],
  ["expected_ctc_lpa", /expected (ctc|salary|compensation|pay|package|remuneration)|salary expectations?|desired (salary|compensation|pay)|\bectc\b|expected annual/i],
  ["current_ctc_lpa", /current (ctc|salary|compensation|package|remuneration|pay)|present (ctc|salary)|\bcctc\b|\bctc\b|annual (salary|ctc|compensation)|\blpa\b/i],
  ["age_over_18", /are you (an? )?(adult|minor)/i],
  ["total_experience_years", /(total|overall|relevant|professional|work) (work )?experience|years? of (work |professional |relevant )?experience|experience \(?(in )?(years|yrs)|how many years|\byoe\b|total exp\b|exp(erience)? in years/i],
  ["willing_to_relocate", /relocat/i],
  ["date_available", /start date|date available|available (to start|from|start date)|earliest (start|date|joining|available)|when can you (start|join)|availability date|joining date|date of joining/i],
  ["preferred_location", /preferred (work |job )?(location|city|cities|locations)|location preference|desired (work )?location|willing to work (in|from)/i],
  ["how_did_you_hear", /how did you (hear|find|learn|come across)|hear about (us|this)|referral source|source of (application|referral|hire)|where did you (hear|find|see)|\bsource\b/i],
  ["why_role", /why (this|the) (role|position|job|opportunity)|why are you (interested in|applying (for|to)) (this|the) (role|position|job)|interest(ed)? in (this|the) (role|position)|why do you want this (role|job|position)/i],
  ["why_company", /why (do you want to|would you like to|are you interested in|do you wish to) (work|join)|why (us|this company|our company)|interest(ed)? in (working (at|for|with)|joining)|what (excites|attracts|interests) you about (us|our|the company|working)|why (join|work (at|for|with))/i],
  ["cover_letter_text", /cover ?letter|motivation(al)? letter/i],
  ["about_you", /about yourself|tell us about you|describe yourself|introduce yourself|professional summary|\bsummary\b|\bbio\b|profile summary/i],
  ["additional_info", /additional (information|info|details|comments)|anything else|other (information|comments)|\bcomments?\b|\bnotes?\b/i],
  ["linkedin_url", /linked ?in/i],
  ["github_url", /git ?hub/i],
  ["portfolio_url", /portfolio|personal (website|site|page)|\bwebsite\b|\bblog\b|other (link|url|website)s?|\burls?\b/i],
  ["phone_country_code", COUNTRY_CODE],
  ["unknown", /device type|phone type|\bextension\b|\bext\.?$/i],
  ["email", /e-?mail/i],
  ["phone", /phone|mobile|contact (number|no)|\bcell\b|telephone|whats ?app/i],
  ["first_name", /first ?name|given name|\bfname\b|forename/i],
  ["last_name", /last ?name|surname|family name|\blname\b/i],
  ["current_company", /current (company|employer|organi[sz]ation)|company name|employer( name)?\b|^company$|present (company|employer)|organi[sz]ation|^org$|most recent (company|employer)/i],
  ["current_title", /current (job )?(title|designation|role|position)|job title|designation|^title$|position title|current role|most recent (title|role)/i],
  ["graduation_year", /graduation (year|date)|year of (graduation|passing|completion)|passing (out )?year|passed out|\bbatch\b|grad(uation)? year/i],
  ["education_degree", /\bdegree\b|qualification|education(al)? level|highest education|\bcourse\b|discipline/i],
  ["education_school", /school|university|college|institut(e|ion)|alma mater/i],
  ["skills", /\bskills?\b|technologies|tech stack|competenc|expertise/i],
  ["full_name", /full name|^name$|^your name|legal name|candidate name|applicant name|^name\b|\bname$/i],
  ["city", /\bcity\b|\btown\b/i],
  ["country", /country|^region$/i],
  ["current_location", /current location|^location$|location|where are you (currently )?(based|located)|based (in|out of)|residing|place of residence/i],
  ["resume_file", /resume|résumé|\bcv\b|curriculum vitae/i],
];

/** "currentCTC" -> "current ctc", "job_application[first_name]" -> "job application first name", "urls[LinkedIn]" -> "urls linkedin". */
export function humanizeName(name: string): string {
  return squash(name.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_\-[\].:]+/g, " ")).toLowerCase();
}

export class FieldClassifier {
  constructor(private readonly rules: readonly Rule[] = RULES) {}

  classify(field: FieldDescriptor, hints: Readonly<Record<string, FieldKey>> = {}): Classification {
    const label = squash(field.label);
    if (field.html_type === "file") return this.classifyFile(field);

    for (const candidate of [field.name, field.field_id]) {
      const hit = candidate ? hints[candidate.toLowerCase()] : undefined;
      if (hit) return { key: hit, confidence: 0.97, reason: `adapter hint for "${candidate}"` };
    }
    const byLabel = this.match(label);
    if (byLabel) return { key: byLabel, confidence: label.length > 140 ? 0.82 : 0.92, reason: `label "${label.slice(0, 60)}"` };
    const name = humanizeName(field.name || "");
    const byName = this.match(name);
    if (byName) return { key: byName, confidence: 0.85, reason: `name "${field.name}"` };
    const idName = /^af-\d+$/.test(field.field_id) ? "" : humanizeName(field.field_id);
    const byId = this.match(idName);
    if (byId) return { key: byId, confidence: 0.84, reason: `id "${field.field_id}"` };
    const byPlaceholder = this.match(squash(field.placeholder));
    if (byPlaceholder) return { key: byPlaceholder, confidence: 0.8, reason: `placeholder "${field.placeholder}"` };
    return { key: "unknown", confidence: 0, reason: "no rule matched" };
  }

  private classifyFile(field: FieldDescriptor): Classification {
    const text = `${field.label} ${humanizeName(field.name)} ${humanizeName(field.field_id)}`;
    if (/cover ?letter|motivation/i.test(text)) return { key: "cover_letter_file", confidence: 0.95, reason: "file upload labelled cover letter" };
    if (/resume|résumé|\bcv\b|curriculum/i.test(text)) return { key: "resume_file", confidence: 0.96, reason: "file upload labelled resume" };
    if (/transcript|portfolio|writing sample|photo|id proof|passport|certificate/i.test(text)) return { key: "unknown", confidence: 0, reason: "file upload for another document" };
    return { key: "resume_file", confidence: 0.7, reason: "unlabelled file upload (assumed resume)" };
  }

  private match(text: string): FieldKey | undefined {
    if (!text) return undefined;
    for (const [key, re] of this.rules) if (re.test(text)) return key;
    return undefined;
  }
}
