# ApplyForge shared contracts (source of truth for backend, extension and tests)

## Canonical field keys (FieldKey)
Identity: first_name, last_name, full_name, email, phone, phone_country_code, current_location, city, country, linkedin_url, github_url, portfolio_url
  phone_country_code = the dial-code control next to a phone box ("Phone country code", "ISD code"); its value is the
  dial code of profile.country (else the phone's +prefix), e.g. India -> "+91" or the option containing "+91".
Docs: resume_file, cover_letter_file, cover_letter_text
Work: current_company, current_title, total_experience_years, skills, notice_period_days, current_ctc_lpa, expected_ctc_lpa, willing_to_relocate, date_available, preferred_location
Education: education_degree, education_school, graduation_year
Free text (answer generator): why_company, why_role, about_you, additional_info, how_did_you_hear
SENSITIVE (never guessed, never LLM; only from profile.explicit_answers[key], else left empty + needs_review):
  work_authorization, requires_sponsorship, gender, race_ethnicity, veteran_status, disability_status,
  criminal_record, legal_declaration, privacy_consent, age_over_18
Fallback: unknown

## Field descriptor (extension -> backend)
{ "field_id": str, "label": str, "name": str, "html_type": "text|email|tel|url|number|textarea|select|radio|checkbox|combobox|file|date",
  "required": bool, "options": [str], "maxlength": int|null, "placeholder": str, "section": str }

## Mapping result (backend -> extension)
{ "field_id": str, "key": FieldKey, "value": str|list|bool|null,
  "source": "profile|explicit|rule|template|llm|none", "confidence": 0..1, "needs_review": bool, "reason": str }
Rule: needs_review = true when confidence < 0.75, source in {llm,none}, or key is SENSITIVE without explicit answer.

## REST API (prefix /v1, JSON, Bearer JWT except auth + health)
POST /v1/auth/register {email,password} -> 201 {user_id}
POST /v1/auth/token {email,password} -> {access_token, token_type:"bearer", expires_in}
GET  /v1/profile -> CandidateProfile ; PUT /v1/profile CandidateProfile -> CandidateProfile
POST /v1/resumes (multipart file OR {text}) -> {resume_id, parsed:{skills, emails, phones, education, experience_years, links}}
POST /v1/jobs {url,title,company,location,description,platform} -> {job_id, job_url_hash, cached:bool}
POST /v1/match {job_id} -> {score:0..100, matched:[str], missing:[str]}
POST /v1/forms/map {platform,url,fields:[FieldDescriptor]} -> {mappings:[Mapping], template_hit:bool}
POST /v1/answers {job_id?, questions:[{field_id,label,maxlength}]} -> {answers:[{field_id,text,confidence,needs_review,grounding:[str]}]}
POST /v1/validate {fields:[FieldDescriptor], values:{field_id:value}} -> {ok:bool, issues:[{field_id,code,message,severity}]}
POST /v1/applications {job_url,company,title,platform,form_fingerprint,status,approved_at,override_duplicate?} -> 201 Application | 409 {detail:"duplicate", existing_id}
  (an open row for the job - draft|filled|approved|failed|withdrawn - is updated in place; 409 only for submitted|unverified;
   omitted descriptive fields keep their values)
GET  /v1/applications?status= -> [Application] ; GET /v1/applications/{id} ; PATCH /v1/applications/{id} {status}
  (state machine in LLD section 5; illegal transition -> 409 {detail, from, to, allowed}; submitted without approved_at -> 422)
PUT  /v1/settings/llm-key {provider,api_key} -> 204 (stored Fernet-encrypted, never returned)
GET /healthz, GET /readyz, GET /metrics

Application.status: draft|filled|approved|submitted|unverified|failed|withdrawn

## CandidateProfile
{ full_name, first_name, last_name, email, phone, current_location, city, country, preferred_locations:[str],
  linkedin_url, github_url, portfolio_url, current_company, current_title, total_experience_years:number,
  skills:[str], target_roles:[str], education:[{degree,school,graduation_year}], current_ctc_lpa:number|null,
  expected_ctc_lpa:str|null, notice_period_days:int|null, willing_to_relocate:bool|null,
  summary:str, explicit_answers:{SENSITIVE_KEY: str}, skill_years?:{skill: number} }
skill_years is optional. Per-skill questions ("years of experience with Python") use only skill_years, never
total_experience_years; without an entry they are left empty + needs_review.
Real values come only from a seed file (backend/seed/candidate_profile.local.json, gitignored) or the UI. Tests use synthetic people.

## Extension engine test hook (for Playwright)
`extension/dist-test/engine.iife.js` defines `window.ApplyForge` with:
  detect(): {platform, isJobPage, isApplicationForm, job:{title,company,location,description,url}}
  analyze(): FieldDescriptor[]   (current step only)
  fill(mappings: Mapping[], files?: {field_id:{name,type,base64}}): Promise<{filled:[id], skipped:[{field_id,reason}]}>
  validate(): {ok, issues:[...]}
  nextStep(): Promise<{moved:bool, step:int}>     (multi-step only, never submits)
  approve(): string  /  submit(token): Promise<{submitted:bool, verified:bool, reason}>
  mapLocal(fields, profile): Mapping[]   (rules-only mapper, used offline and in tests)
submit() refuses without a valid token, if a CAPTCHA element is present ([data-captcha], iframe[src*=captcha], .g-recaptcha, .h-captcha), or if the form fingerprint changed.
