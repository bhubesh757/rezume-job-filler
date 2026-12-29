# ApplyForge — Security

ApplyForge acts inside a person's browser on third-party career sites and holds personal data. The design goal: **it can
help fill a form, but it cannot apply for anyone without that person's explicit, per-application click, and it never
handles their credentials.**

## 1. Assets

| Asset | Where | Sensitivity |
|---|---|---|
| Candidate profile (name, contact details, salary, explicit sensitive answers) | `candidate_profiles.data` (Postgres); copy in `chrome.storage.local` (`af.profile`) | High (PII) |
| Resume file and parsed facts | `chrome.storage.local` (`af.resume`); `resumes.parsed` | High (PII) |
| Approval HMAC key and used nonces | `chrome.storage.session` (`af.approval.key`, `af.approval.used`) | Critical: controls submits |
| JWT access token | `chrome.storage.session` (`af.auth.token`) | High |
| User LLM API keys | `api_keys.encrypted_key` (Fernet) | High |
| `JWT_SECRET`, `FERNET_KEY`, provider keys | `.env` / environment only | Critical |
| Application history, audit log | `applications`, `audit_log` | Medium |

## 2. Threat model

Trust boundaries: (1) the career-site page (untrusted DOM and script), (2) the content script (same tab as the page),
(3) the background service worker and side panel (trusted extension contexts), (4) the backend, (5) LLM providers,
(6) Postgres/Redis on the private compose network. See [`diagrams/hld-components.png`](diagrams/hld-components.png).

| Threat | Example | Control | Where |
|---|---|---|---|
| Unwanted submission | page script or a bug triggers Submit | Only `SubmitGuard` may click a submit control; needs an approval token; one click, no retry | `extension/src/core/SubmitGuard.ts`; `tests/safety.test.ts` |
| Forged / replayed approval | page reuses or crafts a token | HMAC-SHA256 with a 32-byte key that never leaves `chrome.storage.session` (`TRUSTED_CONTEXTS`); claims bind application id + form fingerprint + values hash; 5-min expiry; nonce consumed on use | `core/ApprovalService.ts`, `background/index.ts` |
| Approve one thing, submit another | values change after review (page script, autofill race) | Token bound to `valuesHash`; `SubmitGuard` re-snapshots right before `consume` | `core/SubmitGuard.ts`, `core/FormAnalyzer.ts` |
| Spoofed messages to the background | a web page or another extension calls `runtime.sendMessage` | Panel requests accepted only from extension pages (`sender.url` = extension origin); content questions only from own content scripts (`sender.id === chrome.runtime.id` with a tab) | `background/index.ts`, `background/router.ts` |
| Over-broad browser access | reading every site | Permissions: `activeTab`, `scripting`, `storage`, `sidePanel`; hosts only `localhost:8000`/`127.0.0.1:8000`; `https://*/*` optional and asked at runtime; content script injected on demand | `extension/public/manifest.json` |
| Script injection into extension pages | XSS in the side panel | MV3 CSP: `script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`; React escapes text | manifest |
| Credential scraping | reading password/OTP fields | `FormAnalyzer` skips `type=password` inputs; backend `FieldClassifier.SECRET` blocks passwords, OTP/2FA/MFA codes, PINs, SSN/Aadhaar/PAN/passport/licence, bank/card numbers, CAPTCHA and date-of-birth fields (`blocked_reason`, never filled) | `core/FormAnalyzer.ts` (`SKIP_TYPES`), `backend/applyforge/services/field_classifier.py` |
| Bot-check evasion | solving CAPTCHA, bypassing MFA | Never attempted. CAPTCHA selectors (`[data-captcha]`, `iframe[src*=captcha]`, `.g-recaptcha`, `.h-captcha`, `.cf-turnstile`, `#px-captcha`) block Approve and Submit; MFA/login walls are left to the person | `core/dom.ts`, `adapters/base.ts` |
| False statements on the person's behalf | guessing visa status, EEO, criminal record, declarations, consent, age | Sensitive keys only from `explicit_answers` (§6), enforced in three places; marketing opt-ins never ticked | mapper, `enforceMappingRules`, `AutofillEngine` |
| Prompt injection via job text or labels | "ignore previous instructions..." in a JD | LLM returns JSON only, holds no tools; system prompt marks page text as untrusted; mapper keeps only allowed keys and caps confidence at 0.7; answer guard rejects unsupported names, numbers, contact details; everything is reviewed before fill | `ai/llm.py`, `services/mapper.py`, `services/answer_generator.py`, `ai/guardrails.py` |
| PII leakage to LLMs | sending email/phone to a provider | Mapping sends labels/names/options only, no profile values; answers send ranked facts with `scrub_contact()` applied; stub provider by default | `services/mapper.py`, `ai/guardrails.py` |
| PII in logs | emails in error logs | Every JSON log record and every audit `details` passes `redact()` (emails, phones, PAN/Aadhaar-like ids, JWTs, API keys, `password=`); dict keys like `password`, `token`, `api_key`, `authorization` become `[REDACTED]`; validation errors never echo input | `security.py`, `logging_config.py`, `main.py` |
| Stolen API key at rest | DB dump | User LLM keys Fernet-encrypted with `FERNET_KEY`; never returned; provider `__repr__` hides the key | `security.SecretBox`, `routers/settings.py`, `ai/llm.py` |
| Account takeover | password guessing | scrypt (N=2^14, r=8, p=1, 16-byte salt); constant-time compare; same work for unknown emails; per-IP rate limit on `/v1/auth/*`; failed logins audited | `security.py`, `routers/auth.py` |
| Token misuse | forged or stale JWT | HS256 with `JWT_SECRET` (≥ 32 chars in prod), requires `exp`, `sub`, `iat`, `iss`, `typ=access`; TTL 1 h; stored in session storage only | `security.py`, `deps.py` |
| Abuse / DoS | floods, huge bodies | 60 req/min per user and per IP (429 + `Retry-After`); body ≤ 6 MiB; upload ≤ 5 MiB; list/field/option/question caps in schemas | `ratelimit.py`, `main.py`, `schemas.py` |
| Cross-user access | reading another user's application | Every query filters by `user_id` from the JWT; foreign ids → 404 | `services/*`, `routers/*` |
| Container escape / lateral movement | compromised api process | Non-root uid 10001, read-only root FS, `cap_drop: ALL`, `no-new-privileges`; only `127.0.0.1:8000` published; Postgres/Redis not published | `backend/Dockerfile`, `docker-compose.yml` |
| Insecure backend URL | sending the JWT over plain HTTP to a remote host | `validBackendUrl()` accepts `https://` or `http://localhost` / `http://127.0.0.1` only, no userinfo | `background/settings.ts` |
| Misconfigured production | default secrets | `APP_ENV=prod` refuses to start without `JWT_SECRET` (≥ 32, not the dev value) and `FERNET_KEY`; `/docs` disabled in prod; compose requires both | `config.py`, `docker-compose.yml` |

## 3. Permissions (minimised)

```json
"permissions": ["activeTab", "scripting", "storage", "sidePanel"],
"host_permissions": ["http://localhost:8000/*", "http://127.0.0.1:8000/*"],
"optional_host_permissions": ["https://*/*"]
```
No `tabs`, `cookies`, `webRequest`, `history`, `downloads`, or content scripts declared in the manifest. The content script
runs only in a tab where you clicked the toolbar icon (or a site you granted later in Settings), in the top frame.

## 4. Approval token (details)

`token = base64url(JSON claims) + "." + base64url(HMAC-SHA256(key, base64url(claims)))`

| Claim | Meaning |
|---|---|
| `aid` | application id returned by `POST /v1/applications` |
| `fp` | `formFingerprint`: SHA-256 of origin + path and the sorted structure (type, name, label, required, options) of the current step |
| `vh` | `valuesHash`: SHA-256 of every `field_id=value` on the step |
| `exp` | now + 5 min |
| `nonce` | 16 random bytes; recorded on `consume`, rejected afterwards |
| `ovr` | you confirmed the duplicate warning |

Verification (`ApprovalService.verify`): format → constant-time signature check → expiry → nonce unused → `aid` (when
given) → `fp` → `vh`. The key is generated per browser session and never sent to the page, the content script or the
backend.

## 5. Audit log

`audit_log(user_id, action, entity_type, entity_id, request_id, details, created_at)`, written in the same transaction
as the change. Actions: `auth.register`, `auth.login_failed`, `profile.update` (field names only), `resume.upload`
(content type, skill count), `forms.map` (counts), `answers.generate` (count), `application.create`,
`application.status {from, to}`, `application.override_duplicate`, `settings.llm_key` (provider only). Details are
redacted before storage. There is no API to read or delete audit rows.

## 6. Sensitive questions policy

Keys: `work_authorization`, `requires_sponsorship`, `gender`, `race_ethnicity`, `veteran_status`, `disability_status`,
`criminal_record`, `legal_declaration`, `privacy_consent`, `age_over_18`.

1. Never guessed, never sent to an LLM, never drafted by `/v1/answers` (refused with an empty answer).
2. Filled only from `profile.explicit_answers[key]`, which you write yourself (seed file or Settings import, or an edit in
   the side panel, which becomes `source: "explicit"`).
3. For selects/radios the saved answer must match an option with score ≥ 0.85, otherwise the field stays empty.
4. Re-checked three times: backend `AIFieldMapper._sensitive`, background `enforceMappingRules`, and `AutofillEngine`
   (skips any sensitive key whose source is not `explicit`).
5. Marketing opt-ins (job alerts, talent community, newsletters) are never ticked.

## 7. Secrets handling

* `.env` is git-ignored; `make env` generates `JWT_SECRET`, `FERNET_KEY`, `POSTGRES_PASSWORD` locally (`chmod 600`).
* Real profiles go in `backend/seed/candidate_profile.local.json` (git-ignored); the example file is synthetic.
* Tests and docs use synthetic people only (`Asha Verma`, `Asha Synthetic`, `example.com`).
* Rotating `FERNET_KEY` makes stored user LLM keys undecryptable; the API then falls back to the server key and logs a
  warning (users must re-save their key).

## 8. Known limitations

* Revoked tokens are kept in the cache; if Redis is down a signed-out token stays valid until it expires (1 h).
* CORS is an explicit allowlist: `chrome-extension://<id>` for each id in `CORS_EXTENSION_IDS`, the exact origins in
  `CORS_ORIGINS`, and (outside `APP_ENV=prod`) `http://localhost:5173` / `http://127.0.0.1:5173`. Wildcards are rejected
  at start-up and an extension id must be 32 letters `a-p`. With no id set, no extension origin is allowed (the extension's
  service worker still reaches the API through its `host_permissions`, which Chrome does not subject to CORS). CORS is
  not an auth control: every `/v1` call still needs a JWT.
* Redaction is pattern-based and can miss unusual PII formats.
* In dev/test without `JWT_SECRET` a fixed development secret is used (a warning is logged); never expose such a server.
* Cross-origin iframes are not reached, so their fields are never filled (and never read).
* The status graph is enforced server-side (illegal `PATCH` transitions return 409, see LLD §5), but a `POST` for a job
  whose row is still open re-uses that row without a transition check (it carries the new approval).
* No external penetration test or dependency audit has been run; `npm audit` reports dev-only advisories in vitest's
  dependency tree (not shipped in `dist/`).
