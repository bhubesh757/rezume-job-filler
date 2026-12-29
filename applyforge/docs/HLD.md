# ApplyForge — High-Level Design

ApplyForge helps one person apply to jobs faster without losing control. A Chrome MV3 extension reads the job page and the
application form, fills it from the person's own profile, shows every value for review, and submits **only after the
person clicks Approve for that one application**. A FastAPI backend keeps the profile, maps form fields, drafts grounded
answers and tracks applications.

![Component diagram](diagrams/hld-components.png)

Related: [LLD](LLD.md) · [Architecture + ADRs](ARCHITECTURE.md) · [API](API_SPEC.md) · [Security](SECURITY.md) ·
[Testing](TESTING.md) · [Contracts](CONTRACTS.md) · diagrams in [`diagrams/`](diagrams/) (sources in
[`diagrams/src/`](diagrams/src/)).

## 1. Scope

| In scope (built) | Out of scope (not built) |
|---|---|
| Job detection and job info extraction on Greenhouse, Lever, Workday, iCIMS, LinkedIn Easy Apply, Naukri, plus a generic adapter | Auto-applying in bulk, scheduling, crawling job boards |
| Form analysis, rule-based mapping, template learning, optional LLM classification | Solving or bypassing CAPTCHA, MFA or login walls |
| Reviewed autofill (text, select, radio, checkbox, combobox, file upload, React inputs, multi-step) | Filling sensitive questions by guess |
| Approval-gated single submit + confirmation check | Creating accounts or signing in on career sites |
| Application tracker with duplicate detection, audit log | Chrome Web Store listing, hosted multi-tenant deployment |
| Grounded answer drafting (`/v1/answers`, LangGraph), shown in the side panel as reviewable drafts | Sending sensitive questions to the LLM or auto-accepting drafts |

## 2. The 16 services

Numbers match [`diagrams/hld-components.png`](diagrams/hld-components.png). "Ext" = extension (`extension/src/`),
"API" = backend (`backend/applyforge/`).

| # | Service | Where | Responsibility | Talks to |
|---|---|---|---|---|
| 1 | Extension UI (side panel) | Ext `sidepanel/` (React 19 + Zustand) | Job, Fill, Review, Tracker, Settings screens. Shows each mapped field with value, source, confidence; your edit turns a value into an explicit answer. The Approve button is gated by `approveGate()` (required fields, CAPTCHA, validation errors, duplicate, kill switch). | 2 via `chrome.runtime.sendMessage` |
| 2 | Background service worker | Ext `background/` | `BackgroundRouter` orchestrates one application; `ApiClient` (8 s timeout, Bearer JWT); `HealthMonitor` (`/readyz` every 60 s, badge `OFF`); `ApprovalService` issues/verifies approval tokens; `SettingsStore`. Holds the JWT and the approval HMAC key in `chrome.storage.session`. | 1, 3, backend |
| 3 | Content script | Ext `content/index.ts` + `core/PageEngine.ts` | Injected on demand (`activeTab` + `scripting`). Runs detection, analysis, autofill, validation and `SubmitGuard` inside the tab. Never holds the approval key: it asks the background to verify/consume tokens. | 2, page DOM |
| 4 | Job detection | Ext `core/JobDetector.ts`, `JobExtractor.ts` | Platform, `isJobPage`, `isApplicationForm`, job title/company/location/description via adapter selectors, JSON-LD and meta tags. | 3, 10 |
| 5 | Form analysis | Ext `core/FormAnalyzer.ts`, `FieldClassifier.ts` | Field descriptors for the current step (shadow DOM, same-origin iframes, radio/checkbox groups, ARIA comboboxes, hidden file inputs); structure `formFingerprint` and `valuesHash`. | 3, 10 |
| 6 | AI field mapping | API `services/mapper.py` (`AIFieldMapper`), `field_classifier.py`, `templates.py` | Field → canonical `FieldKey` + value. Order: rules → learned template → LLM (only fields still unknown). Blocks secrets and marketing opt-ins. Sensitive keys only from `explicit_answers`. | 7, 13, 14, 15 |
| 7 | Candidate profile | API `services/profile_repo.py` | One JSON profile per user (`candidate_profiles.data`); `GET/PUT /v1/profile`; seed CLI `python -m applyforge.seed`. | 15 |
| 8 | Resume parsing | API `services/resume_parser.py` | PDF (pypdf), DOCX (python-docx) or text → skills, emails, phones, education, links, experience years. Parse cached by content SHA-256 for 7 days. | 14, 15 |
| 9 | Answer generation | API `services/answer_generator.py` | LangGraph `StateGraph`: classify → retrieve → direct \| draft → guard → score (or refuse). Uses only profile facts; `ai/guardrails.py` blocks invented names, numbers and contact details. | 7, 13 |
| 10 | Adapter registry | Ext `core/CompanyAdapterRegistry.ts` + `adapters/`; API `services/adapters.py` | Ext: which adapter owns a page (`detect`, `jobInfo`, `fieldHints`, `nextButton`, `submitButton`, `confirmation`, `captchaPresent`). API: `detect_platform(url)` over 12 host patterns, metadata cached 1 h. | 4, 5, 6 |
| 11 | Validation | Ext `core/ValidationEngine.ts`; API `services/validation.py` | Required, email/phone/url/number/date, maxlength, options; the extension also reads native validity and `aria-invalid` messages. Errors block Approve. | 3 / `POST /v1/validate` |
| 12 | Tracker | Ext `core/ApplicationTracker.ts`, `DuplicateApplicationDetector.ts`; API `services/applications.py` | Records each application; one row per (user, canonical job URL hash) → 409 on duplicate; `submitted` requires `approved_at`; offline copy with `pending_sync`. | 2, 15 |
| 13 | LLM provider abstraction | API `ai/llm.py` | `LLMProvider.complete_json(system, user, schema, timeout)`; `StubProvider` (default, offline), `GeminiProvider`, `OpenAIProvider`, `AzureOpenAIProvider`, `UnavailableProvider`. Every failure is an `LLMError` → callers fall back. | external LLM |
| 14 | Redis cache | API `cache.py` (`CacheManager`: `RedisCache`, `InMemoryCache`, `NullCache`) | JD 24 h, adapter 1 h, resume parse 7 d, map templates 7 d, rate-limit windows. Any Redis error → logged bypass. | — |
| 15 | PostgreSQL | API `models.py`, `db.py`, Alembic `0001_initial` | System of record: users, profiles, resumes, jobs, applications, map_templates, answers, audit_log, api_keys. SQLite is the dev/test default. | — |
| 16 | Auth & secrets | API `security.py`, `deps.py`, `ratelimit.py`, `routers/auth.py`, `routers/settings.py` | scrypt password hashes, HS256 JWT (`JWT_SECRET`), Fernet-encrypted user LLM keys (`FERNET_KEY`), per-user and per-IP rate limits, audit log with PII redaction. | all `/v1` routes |

## 3. Main interactions

![Sequence: one application](diagrams/seq-apply.png)

1. **Detect** — your toolbar click opens the side panel and grants `activeTab`. Background sends `af:detect`; the
   content script answers `{platform, isJobPage, isApplicationForm, job}`. Background calls `POST /v1/jobs` and
   `POST /v1/match` (score shown on the Job screen).
2. **Map** — `af:analyze` returns the current step's `FieldDescriptor[]`; background calls `POST /v1/forms/map`.
   The response is re-checked by `enforceMappingRules` (a sensitive key that is not `explicit` loses its value).
   Backend down, 401 or 403 → `LocalFieldMapper` maps from the profile copy in `chrome.storage.local` (rules only).
3. **Fill** — you edit rows; `af:fill` runs `AutofillEngine` handlers. Multi-step forms: `af:next` clicks only
   Next/Continue (never a submit control), then map + fill again.
4. **Review** — `af:snapshot`, `af:captcha`, `af:validate` and the local duplicate check feed `approveGate()`.
5. **Approve** — your click → `approveAndSubmit`: background re-checks kill switch, CAPTCHA, validation, duplicate;
   `POST /v1/applications` with `status=approved`, `approved_at`; then `ApprovalService.issue(aid, fingerprint, valuesHash)`.
6. **Submit + verify** — `af:submit {token}`: `SubmitGuard` verifies (via background), re-snapshots, consumes the token,
   clicks the adapter's submit button **once**, polls `adapter.confirmation()` for up to 10 s.
7. **Track** — `markSubmitted(jobUrl)` locally, `PATCH /v1/applications/{id}` to `submitted`, `unverified`, or back to
   `filled` when the submit was refused.

Failure paths: [`diagrams/seq-failures.png`](diagrams/seq-failures.png). Status graph:
[`diagrams/state-machine.png`](diagrams/state-machine.png).

## 4. Non-functional requirements

| Area | Requirement | How it is met (or where it is only a target) |
|---|---|---|
| Safety | No submission without a per-application human click; never solve CAPTCHA/MFA | Approval token bound to fingerprint + values, 5 min, single use; `SubmitGuard` is the only clicker (`tests/safety.test.ts`); CAPTCHA selectors checked three times |
| Truthfulness | Never invent sensitive answers or facts | Sensitive keys only from `explicit_answers` (checked in mapper, background and `AutofillEngine`); answer guard rejects unsupported names/numbers |
| Privacy | Minimal PII leaves the machine; none in logs | Audit details and every log record pass `redact()`; LLM gets labels and scrubbed facts, never email/phone; templates store no values |
| Security | Authenticated API; secrets encrypted | JWT on every `/v1` route except auth; Fernet for stored LLM keys; prod refuses to start without `JWT_SECRET`/`FERNET_KEY` |
| Availability | Backend or Redis outage must not block a person | Extension rules-only offline mode; Redis errors bypassed; `/readyz` depends on the DB only |
| Latency (target) | Map p95 < 1.5 s on the rules/template path; LLM path bounded by `LLM_TIMEOUT_SECONDS` (20 s) | Rules and templates are in-process/Redis lookups; one batched LLM call per step. Not load-tested. |
| Limits | Bounded inputs | Body 6 MiB (413), upload 5 MiB, 300 fields, 500 options, 50 questions, JD 50 000 chars, 60 req/min |
| Observability | Every request traceable | `X-Request-ID` echo/generation, JSON logs, Prometheus `/metrics` (requests, latency, mapping sources, answers, cache hits, 429s) |
| Portability | Runs on a laptop | `docker compose up` or a venv with SQLite; extension loaded unpacked |
| Testability | Deterministic, offline tests | `StubProvider`, fakeredis, SQLite, synthetic forms; real Postgres/Redis tests behind env vars |

## 5. Capacity estimate — single user

Assumptions: 10 applications per working day, 2 form steps each, 30 fields per step, Chrome open 10 h/day.

| Item | Per application | Per day | Per year (250 days) |
|---|---|---|---|
| API calls (jobs, match, map ×2, applications create + patch) | ~6 | ~60 | ~15 000 |
| Health pings (`/readyz`, every 60 s while Chrome runs) | — | ~600 | ~150 000 |
| `/v1/forms/map` request size | ~10 KB per step | ~200 KB | ~50 MB |
| LLM calls (only unknown fields; templates remove repeats) | 0–1 per step | ≤ 20 | ≤ 5 000 |
| Postgres growth (job ~5 KB + application ~1 KB + audit ~2 KB) | ~8 KB | ~80 KB | ~20 MB |

A laptop runs this with no tuning: SQLite is enough; Redis is optional.

## 6. Capacity estimate — 10 000 users (design, not built)

Assumptions: 30 % daily active (3 000), 10 applications each per day, 5× peak factor.

| Item | Estimate | Note |
|---|---|---|
| Applications/day | 30 000 | |
| Business API calls/day | ~180 000 → ~2 rps avg, ~10 rps peak | |
| Health pings/day | 3 000 users × 600 = 1.8 M → ~21 rps avg | Dominant load; `/readyz` touches the DB. **Change before scaling:** ping `/healthz` (no DB) or ping only while the side panel is open. |
| LLM calls/day | ≤ 60 000 → ~0.7 rps avg, ~4 rps peak, ~20 in flight at 5 s each | `map_templates` is shared across users (no values), so the LLM share falls as templates accumulate |
| Postgres growth | ~240 MB/day, ~60 GB/year | Partition or expire `audit_log` and `answers`; `jobs.description` is the largest column |
| Redis memory | ~150 MB (JD cache for ~20 000 distinct jobs/day × 5 KB, templates, rate-limit keys) | `maxmemory` 256 MB in compose; use ≥ 1 GB in production |
| API pods | 2–4 × 1 vCPU uvicorn workers | CPU spikes: scrypt on login (~50 ms each), PDF parsing; both bounded by rate limits |
| DB connections | pool 10 + overflow 20 per pod → ≤ 120 | Add PgBouncer beyond 4 pods |

Needed for 10k users that the repo does not have: TLS termination, managed Postgres + Redis, secrets manager, JWT
revocation/refresh, per-tenant LLM budgets, log shipping, alerting, and a migration job separate from app start.

## 7. Trade-offs

| Decision | Chosen | Alternative | Why / cost |
|---|---|---|---|
| Mapping strategy | Rules → template → LLM | LLM first | Deterministic, fast, cheap, testable; cost: rules need upkeep per platform. LLM confidence is capped at 0.7 so its answers are always reviewed. |
| Where approval lives | Extension: HMAC token from a per-session key in `chrome.storage.session` | Server-signed approval | Works offline and the key never reaches the page; cost: approvals are void after a browser restart (acceptable: approve again). |
| Who clicks submit | One class (`SubmitGuard`), one click, no retry | Retry on failure | Never double-applies; cost: an unconfirmed submit becomes `unverified` and needs a human check. |
| Host access | `activeTab` + on-demand injection; optional `https://*/*` | Broad host permissions at install | Least privilege; cost: access ends when the tab navigates to another site. |
| Duplicate detection | SHA-256 of the canonical job URL (client list + DB unique constraint) | Fuzzy title/company match | Exact and cheap; cost: the same job at two URLs is not caught, a re-post at the same URL is. |
| Profile storage | One JSON (JSONB) document per user | Normalized tables | Matches the contract one-to-one, easy import/export; cost: no SQL queries into profile fields. |
| Auth | HS256 JWT, 1 h, no refresh | OIDC / sessions | Simple for one user; cost: no server-side revocation (logout drops the token locally). |
| Cache | Redis optional, failures bypassed | Required Redis | Laptop-friendly and resilient; cost: per-instance rate-limit fallback when Redis is down. |
| Rate limiting | Fixed 60 s window per user / IP | Token bucket | Simple with INCR + EXPIRE; cost: bursts at window edges. |
| Background work | None (all inline) | Worker + queue | Nothing long-running exists yet; a worker slot is reserved in the deployment design. |
| Answer drafting | LangGraph graph with explicit refuse/guard nodes | Single prompt | Each step is testable and the guard can veto; cost: an extra dependency. |
| Test realism | Synthetic replicas of public page structures | Live sites | Legal and repeatable; cost: green tests do not prove live sites work. |
