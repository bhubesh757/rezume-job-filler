# ApplyForge API (v1)

Base URL: `http://127.0.0.1:8000` (Docker Compose) or `http://localhost:8000` (venv). JSON in and out. Every `/v1`
route except `/v1/auth/*` needs `Authorization: Bearer <access_token>`. Interactive docs at `/docs` when
`APP_ENV` is not `prod`. Source: `backend/applyforge/routers/*.py`, models in `backend/applyforge/schemas.py`.

All examples below were captured from the Docker Compose stack (`LLM_PROVIDER=stub`) with the synthetic profile
`backend/seed/candidate_profile.example.json` ("Asha Verma", `example.com`). Ids and timestamps will differ.

## Conventions

| Item | Behaviour |
|---|---|
| Request id | Send `X-Request-ID` (`[A-Za-z0-9._-]{1,64}`) or one is generated; it is echoed in the response header and written to logs and `audit_log.request_id` |
| Errors | `{"detail": "..."}`; validation errors: `422 {"detail": [{"loc": [...], "msg": "...", "type": "..."}]}` (input values are never echoed) |
| Unknown fields | Rejected (`extra="forbid"`) on most request bodies; `CandidateProfile` and `FieldDescriptor` ignore unknown keys |
| Rate limit | 60 requests/min per user on `/v1/*`, per client IP on `/v1/auth/*` (`RATE_LIMIT_PER_MIN`). Over the limit: `429 {"detail":"rate limit exceeded"}` with `Retry-After` and `X-RateLimit-Limit` |
| Body size | Requests over 6 MiB → `413 {"detail":"request body too large"}`; resume uploads over 5 MiB → 413 |
| Auth failures | `401 {"detail":"not authenticated"}` (no header) or `{"detail":"invalid or expired token"}`, with `WWW-Authenticate: Bearer` |
| CORS | explicit allowlist: `chrome-extension://<id>` per id in `CORS_EXTENSION_IDS`, exact `CORS_ORIGINS`, and `http://localhost:5173` / `http://127.0.0.1:5173` outside prod; no wildcards; methods GET, POST, PUT, PATCH, DELETE, OPTIONS |
| Server errors | `500 {"detail":"internal error"}`; the exception type is logged, never returned |

## Endpoint index

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/healthz` | – | liveness |
| GET | `/readyz` | – | readiness (DB required, cache reported) |
| GET | `/metrics` | – | Prometheus text |
| POST | `/v1/auth/register` | – (IP limited) | create a user |
| POST | `/v1/auth/token` | – (IP limited) | get an access token |
| GET / PUT | `/v1/profile` | JWT | read / replace your CandidateProfile |
| POST | `/v1/resumes` | JWT | upload (multipart) or send text; returns parsed facts |
| GET | `/v1/resumes` | JWT | list your resumes (id, file name, date) |
| DELETE | `/v1/resumes/{id}` | JWT | delete one resume and its cached parse (204; 404 if not yours) |
| POST | `/v1/tailor` | JWT | resume text for a job, with each change listed (`edits`) |
| POST | `/v1/cover-letter` | JWT | cover letter draft for a job |
| POST | `/v1/auth/refresh` | JWT (IP limited) | swap a valid token for a new one |
| POST | `/v1/auth/logout` | JWT (IP limited) | revoke the token (204) |
| DELETE | `/v1/account` | JWT | delete the account and everything stored for it (204) |
| POST | `/v1/jobs` | JWT | store a job (canonical URL, cached JD) |
| POST | `/v1/match` | JWT | skill match score for a stored job |
| POST | `/v1/forms/map` | JWT | map form fields to profile values |
| POST | `/v1/answers` | JWT | grounded drafts for free-text questions |
| POST | `/v1/validate` | JWT | validate values against field descriptors |
| POST | `/v1/applications` | JWT | record an application (409 on duplicate) |
| GET | `/v1/applications?status=` | JWT | list your applications |
| GET / PATCH | `/v1/applications/{id}` | JWT | read / change status |
| PUT | `/v1/settings/llm-key` | JWT | store your LLM key (Fernet-encrypted, never returned) |

---

## Health

### `GET /healthz`
```json
200 {"status": "ok", "version": "0.1.0"}
```

### `GET /readyz`
```json
200 {"status": "ready", "checks": {"database": "ok", "cache": "ok", "cache_backend": "redis"}}
```
Redis stopped (verified): still `200`, `"cache": "degraded"`. Database unreachable: `503 {"status": "not_ready", ...}`.

### `GET /metrics`
Prometheus text: `applyforge_http_requests_total{method,route,status}`, `applyforge_http_request_seconds{method,route}`,
`applyforge_field_mappings_total{source}`, `applyforge_answers_total{needs_review}`,
`applyforge_cache_lookups_total{kind,result}`, `applyforge_rate_limited_total`.

---

## Auth

### `POST /v1/auth/register`
Email must look like `x@y.z` (lower-cased); password 8–128 characters.
```http
POST /v1/auth/register
{"email": "asha.verma@example.com", "password": "correct-horse-battery"}
```
```json
201 {"user_id": "9359d609a3ea4fb3827ac6f6d4a02960"}
409 {"detail": "email already registered"}
```

### `POST /v1/auth/token`
```http
POST /v1/auth/token
{"email": "asha.verma@example.com", "password": "correct-horse-battery"}
```
```json
200 {"access_token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.<claims>.<signature>", "token_type": "bearer", "expires_in": 3600}
401 {"detail": "invalid email or password"}
```
Token: HS256, claims `sub` (user id), `iss` (`applyforge`), `iat`, `nbf`, `exp` (`JWT_TTL_SECONDS`), `jti`, `typ: "access"`.
A failed login writes `audit_log` `auth.login_failed` (no email stored). Unknown emails take the same scrypt time as
wrong passwords.

---

## Profile

### `GET /v1/profile`
Returns the saved profile, or an empty one (all strings `""`, lists `[]`, numbers `null`) if none was saved.

### `PUT /v1/profile`
Replaces the whole profile. `explicit_answers` accepts **only** the sensitive keys (`work_authorization`,
`requires_sponsorship`, `gender`, `race_ethnicity`, `veteran_status`, `disability_status`, `criminal_record`,
`legal_declaration`, `privacy_consent`, `age_over_18`); any other key → 422. Numeric `expected_ctc_lpa` is stored as a string.
```http
PUT /v1/profile
{
  "full_name": "Asha Verma", "first_name": "Asha", "last_name": "Verma",
  "email": "asha.verma@example.com", "phone": "+91 90000 12345",
  "current_location": "Bengaluru, Karnataka", "city": "Bengaluru", "country": "India",
  "preferred_locations": ["Bengaluru", "Hyderabad", "Remote"],
  "linkedin_url": "https://www.linkedin.com/in/asha-verma-example",
  "github_url": "https://github.com/asha-verma-example",
  "portfolio_url": "https://asha-verma.example.com",
  "current_company": "Northwind Labs", "current_title": "Backend Engineer",
  "total_experience_years": 4,
  "skills": ["Python", "FastAPI", "PostgreSQL", "Redis", "Docker", "Kubernetes", "AWS", "REST APIs"],
  "target_roles": ["Backend Engineer", "Platform Engineer"],
  "education": [{"degree": "MCA", "school": "Lakeside Institute of Technology", "graduation_year": 2021}],
  "current_ctc_lpa": 12, "expected_ctc_lpa": "18", "notice_period_days": 60, "willing_to_relocate": true,
  "summary": "Backend engineer building Python APIs and data services on PostgreSQL and Redis.",
  "explicit_answers": {"work_authorization": "Yes", "requires_sponsorship": "No", "age_over_18": "Yes"}
}
```
`200` returns the stored profile (numbers normalised, e.g. `"total_experience_years": 4.0`). Audit: `profile.update`
with the list of fields set (no values).

---

## Resumes

### `POST /v1/resumes`
Either `multipart/form-data` with one `file` (PDF, DOCX or text; ≤ 5 MiB) or JSON `{"text": "...", "filename": "resume.txt"}`
(text ≤ 200 000 chars). The parse is cached by the SHA-256 of the extracted text for 7 days.
```http
POST /v1/resumes
{"text": "Asha Verma\nasha.verma@example.com +91 90000 12345\nBackend Engineer, Northwind Labs (Jan 2021 - Present)\nSkills: Python, FastAPI, PostgreSQL, Redis, Docker\nMCA, Lakeside Institute of Technology, 2021\nhttps://github.com/asha-verma-example", "filename": "resume.txt"}
```
```json
201 {
  "resume_id": "bfaa73468dba43b78b813434b03cfb29",
  "parsed": {
    "skills": ["Python", "FastAPI", "PostgreSQL", "Redis", "Docker"],
    "emails": ["asha.verma@example.com"],
    "phones": ["+91 90000 12345"],
    "education": [{"degree": "MCA", "school": "Lakeside Institute of Technology", "graduation_year": 2021}],
    "experience_years": 5.9,
    "links": ["https://github.com/asha-verma-example"]
  }
}
```
Multipart: `curl -F file=@resume.pdf -H "Authorization: Bearer $T" http://127.0.0.1:8000/v1/resumes`.
Errors: `413 file too large`, `415` unsupported or unreadable file, `422` missing `file` field or empty file.

---

## Jobs and match

### `POST /v1/jobs`
`url` must be http(s), ≤ 2048 chars; `description` ≤ 50 000 chars. The URL is canonicalised (tracking parameters such as
`utm_*` removed) and hashed; one job per (user, URL hash). `platform` is re-detected from the host. `cached: true` means
the JD was already in Redis (24 h).
```http
POST /v1/jobs
{"url": "https://boards.greenhouse.io/northwindrobotics/jobs/4012345?utm_source=newsletter",
 "title": "Backend Engineer", "company": "Northwind Robotics", "location": "Bengaluru",
 "description": "We need Python, FastAPI, PostgreSQL, Kafka and Kubernetes experience.", "platform": "generic"}
```
```json
200 {"job_id": "fc6e7b9073e24ea98eeae7c69fbf0ffb", "job_url_hash": "b530510ff8016cf1644a327a73f84aa80e4a05cb953816f90beec6c7161108b6", "cached": false}
```
The same URL without `?utm_source=...` returns the same `job_id` with `"cached": true`.

### `POST /v1/match`
```http
POST /v1/match
{"job_id": "fc6e7b9073e24ea98eeae7c69fbf0ffb"}
```
```json
200 {"score": 80, "matched": ["Python", "FastAPI", "PostgreSQL", "Kubernetes"], "missing": ["Kafka"]}
404 {"detail": "job not found"}
```

---

## Forms

### `POST /v1/forms/map`
Up to 300 `FieldDescriptor`s (see [CONTRACTS.md](CONTRACTS.md)). `platform` is re-detected from `url` when given.
```http
POST /v1/forms/map
{"platform": "greenhouse", "url": "https://boards.greenhouse.io/northwindrobotics/jobs/4012345",
 "fields": [
  {"field_id": "first_name", "label": "First Name", "name": "job_application[first_name]", "html_type": "text", "required": true},
  {"field_id": "email", "label": "Email", "name": "job_application[email]", "html_type": "email", "required": true},
  {"field_id": "notice", "label": "Notice period", "name": "notice", "html_type": "select",
   "options": ["Select...", "15 days or less", "1 month", "2 months", "3 months"]},
  {"field_id": "sponsor", "label": "Will you now or in the future require visa sponsorship?", "name": "q_1",
   "html_type": "select", "required": true, "options": ["Yes", "No"]},
  {"field_id": "gender", "label": "Gender", "name": "q_2", "html_type": "select",
   "options": ["Male", "Female", "Decline to self-identify"]},
  {"field_id": "why", "label": "Why do you want to work at Northwind Robotics?", "name": "q_3", "html_type": "textarea", "maxlength": 500},
  {"field_id": "resume", "label": "Resume/CV", "name": "resume", "html_type": "file", "required": true},
  {"field_id": "ssn", "label": "Social Security Number", "name": "ssn", "html_type": "text"}
 ]}
```
```json
200 {
  "mappings": [
    {"field_id": "first_name", "key": "first_name", "value": "Asha", "source": "profile", "confidence": 0.98, "needs_review": false, "reason": ""},
    {"field_id": "email", "key": "email", "value": "asha.verma@example.com", "source": "profile", "confidence": 0.98, "needs_review": false, "reason": ""},
    {"field_id": "notice", "key": "notice_period_days", "value": "2 months", "source": "profile", "confidence": 0.98, "needs_review": false, "reason": ""},
    {"field_id": "sponsor", "key": "requires_sponsorship", "value": "No", "source": "explicit", "confidence": 1.0, "needs_review": false, "reason": ""},
    {"field_id": "gender", "key": "gender", "value": null, "source": "none", "confidence": 0.0, "needs_review": true,
     "reason": "sensitive field: answer it yourself or save an explicit answer"},
    {"field_id": "why", "key": "why_company", "value": null, "source": "rule", "confidence": 0.95, "needs_review": true,
     "reason": "free-text question: draft it with /v1/answers"},
    {"field_id": "resume", "key": "resume_file", "value": null, "source": "rule", "confidence": 0.98, "needs_review": true,
     "reason": "file upload: the extension attaches the selected document"},
    {"field_id": "ssn", "key": "unknown", "value": null, "source": "none", "confidence": 0.0, "needs_review": true,
     "reason": "secret or identity-document field: never filled"}
  ],
  "template_hit": false
}
```
`needs_review` is true when confidence < 0.75, source is `llm` or `none`, or a sensitive key has no explicit answer.
`template_hit` is true when at least one field was resolved by a learned template. Only fields left unknown after rules
and templates are sent to the LLM (labels, names, placeholders, options; never profile values). Audit: `forms.map`
with counts only.

### `POST /v1/validate`
```http
POST /v1/validate
{"fields": [<first four descriptors above>], "values": {"first_name": "Asha", "email": "asha@", "notice": "2 months"}}
```
```json
200 {"ok": false, "issues": [
  {"field_id": "email", "code": "invalid_email", "message": "not a valid email address", "severity": "error"},
  {"field_id": "sponsor", "code": "required", "message": "'Will you now or in the future require visa sponsorship?' is required", "severity": "error"}
]}
```
Codes: `required`, `required_file` (warning), `invalid_email`, `invalid_phone`, `invalid_url`, `invalid_number`,
`invalid_date` (`YYYY-MM-DD`), `maxlength`, `invalid_option`, `invalid_checkbox`, `unknown_field` (warning).
`ok` is false when any issue has severity `error`.

---

## Answers

### `POST /v1/answers`
1–50 questions; optional `job_id` adds the job title/company/description (≤ 4 000 chars, contact details removed) as
context. Answers use only your profile facts; sensitive, legal and structured questions are refused (empty text).
```http
POST /v1/answers
{"job_id": "fc6e7b9073e24ea98eeae7c69fbf0ffb", "questions": [
  {"field_id": "why", "label": "Why do you want to work at Northwind Robotics?", "maxlength": 500},
  {"field_id": "visa", "label": "Are you legally authorized to work in India?", "maxlength": 100}
]}
```
```json
200 {"answers": [
  {"field_id": "why",
   "text": "I currently work as Backend Engineer at Northwind Labs. My core skills include Python, FastAPI, PostgreSQL, Redis, Docker, Kubernetes, AWS, REST APIs. The Backend Engineer at Northwind Robotics is a strong match for that background.",
   "confidence": 0.7, "needs_review": true,
   "grounding": ["profile.current_title", "profile.current_company", "profile.skills"]},
  {"field_id": "visa", "text": "", "confidence": 0.0, "needs_review": true, "grounding": []}
]}
404 {"detail": "job not found"}
```
`grounding` lists the profile fact ids the text relies on. Every answer is stored in `answers`; audit `answers.generate`.
The side panel does not call this endpoint yet.

---

## Applications

`ApplicationOut`:
`{id, job_url, job_url_hash, company, title, platform, form_fingerprint, status, approved_at, attempt, created_at, updated_at}`;
`status` ∈ `draft | filled | approved | submitted | unverified | failed | withdrawn` (default `draft`).

### `POST /v1/applications`
```http
POST /v1/applications
{"job_url": "https://boards.greenhouse.io/northwindrobotics/jobs/4012345", "company": "Northwind Robotics",
 "title": "Backend Engineer", "platform": "greenhouse", "form_fingerprint": "9f2c4e1a",
 "status": "approved", "approved_at": "2026-12-29T10:15:00Z"}
```
```json
201 {"id": "2707a72ed70741de9b4a91909fe89bd5",
     "job_url": "https://boards.greenhouse.io/northwindrobotics/jobs/4012345",
     "job_url_hash": "b530510ff8016cf1644a327a73f84aa80e4a05cb953816f90beec6c7161108b6",
     "company": "Northwind Robotics", "title": "Backend Engineer", "platform": "greenhouse",
     "form_fingerprint": "9f2c4e1a", "status": "approved", "approved_at": "2026-12-29T10:15:00Z",
     "attempt": 1, "created_at": "2026-12-29T17:46:21.823340Z", "updated_at": "2026-12-29T17:46:21.823343Z"}
```
Same job again (tracking parameters do not matter, e.g. `...4012345?gh_src=abc`) while that row is still open
(`draft`, `filled`, `approved`, `failed`, `withdrawn`): `201` with the **same** `id`; the row is updated in place (status,
`approved_at`, and only the descriptive fields you sent). `failed`/`withdrawn` count as a new attempt. Audit
`application.update`. This is how Approve works again after a refused submit.

Same job again once that row is `submitted` or `unverified`:
```json
409 {"detail": "duplicate", "existing_id": "2707a72ed70741de9b4a91909fe89bd5"}
```
`"status": "submitted"` without `approved_at`:
```json
422 {"detail": "approval required: status 'submitted' needs approved_at"}
```
`"override_duplicate": true` re-opens the existing submitted/unverified row: `201` with the same `id`, `attempt: 2` and
the new status. Fields not sent in a request that updates a row (company, title, platform, form_fingerprint) keep their
stored values. `"status": "approved"` without `approved_at` records the server time. Audit: `application.create` /
`application.update` / `application.override_duplicate`.

### `GET /v1/applications?status=submitted`
`200 [ApplicationOut, ...]`, newest first, your applications only. `status` is optional.

### `GET /v1/applications/{id}`
`200 ApplicationOut`; another user's id or an unknown id → `404 {"detail": "application not found"}`.

### `PATCH /v1/applications/{id}`
```http
PATCH /v1/applications/2707a72ed70741de9b4a91909fe89bd5
{"status": "submitted"}
```
`200 ApplicationOut` with `"status": "submitted"`. `submitted` on a row without `approved_at` → 422. Allowed transitions
(anything else → 409; the same status again → 200, no change):

| From | To |
|---|---|
| `draft` | `filled`, `approved`, `withdrawn` |
| `filled` | `approved`, `draft`, `withdrawn` |
| `approved` | `submitted`, `unverified`, `failed`, `filled`, `withdrawn` |
| `unverified` | `submitted`, `failed`, `withdrawn` |
| `failed` | `draft` (retry; needs a new approval), `withdrawn` |
| `submitted` | `withdrawn` |
| `withdrawn` | — (final) |

```json
409 {"detail": "illegal status transition: submitted -> draft", "from": "submitted", "to": "draft", "allowed": ["withdrawn"]}
```
Entering `approved` records `approved_at` (server time); `draft` and `filled` clear it. See
[LLD §5](LLD.md#5-applicationstatus-state-machine). Audit: `application.status` `{from, to}`.

---

## Settings

### `PUT /v1/settings/llm-key`
```http
PUT /v1/settings/llm-key
{"provider": "gemini", "api_key": "<your key, 8-512 chars>"}
```
`204` (empty body). The key is Fernet-encrypted into `api_keys` (one per user and provider) and is never returned by any
endpoint. It is used instead of the server's key when `LLM_PROVIDER` equals `provider`. Audit: `settings.llm_key`
(provider only). Providers: `gemini`, `openai`, `azure`.

## Writing

### `POST /v1/tailor` and `POST /v1/cover-letter`

Request: `{"job_id": "<id from /v1/jobs>"}`; `404` if the job is not yours.

`tailor` returns `summary`, `skills` (those the job asks for first), `missing` (never added), `resume_text`,
`issues` (why model text was rejected) and `edits: [{section, before, after, reason}]`.
`cover-letter` returns `text`, `needs_review: true` and `issues`.

Model text is kept only when every claim is found in the profile facts; otherwise a plain template is used.

## Sessions and deletion

A revoked token is remembered in the cache until it would have expired. If the cache is down, revocation is not
enforced and the token lasts until its one-hour expiry. The extension calls `logout` on sign-out; it does not call
`refresh` yet.

Deleting an account removes the profile, resumes, jobs, applications, answers, stored LLM keys and the user row.
Audit rows stay; they hold ids and counts, no personal data.
