# ApplyForge — Low-Level Design

Every class/interface below names its file and the signatures as they are in the code. Paths are relative to the repo
root. Shared shapes (FieldDescriptor, Mapping, CandidateProfile, field keys) are defined in [CONTRACTS.md](CONTRACTS.md);
Python models live in `backend/applyforge/schemas.py`, TypeScript types in `extension/src/shared/types.ts`.

Several names exist twice (extension and backend). Both are listed; the table says which runs where.

## 1. Class map

| Requested name | Extension (TypeScript) | Backend (Python) |
|---|---|---|
| JobDetector | `extension/src/core/JobDetector.ts` `JobDetector` | `backend/applyforge/services/adapters.py` `detect_platform()` (platform only) |
| JobExtractor | `extension/src/core/JobExtractor.ts` `JobExtractor` | `backend/applyforge/services/job_service.py` `JobService` (stores what the extension extracted) |
| FormAnalyzer | `extension/src/core/FormAnalyzer.ts` `FormAnalyzer` | — |
| FieldClassifier | `extension/src/core/FieldClassifier.ts` `FieldClassifier` | `backend/applyforge/services/field_classifier.py` `FieldClassifier` |
| AIFieldMapper | `extension/src/core/LocalFieldMapper.ts` `LocalFieldMapper` (offline, rules only) | `backend/applyforge/services/mapper.py` `AIFieldMapper` |
| CandidateProfileRepository | `extension/src/background/settings.ts` `SettingsStore.profile()` (local copy) | `backend/applyforge/services/profile_repo.py` `CandidateProfileRepository` |
| ResumeParser | — (the file is attached as-is) | `backend/applyforge/services/resume_parser.py` `ResumeParser` |
| AnswerGenerator | side panel store `draftAnswers()` → `BackgroundRouter` `answers` (sensitive keys/labels dropped) → `POST /v1/answers` | `backend/applyforge/services/answer_generator.py` `AnswerGenerator` |
| AutofillEngine | `extension/src/core/AutofillEngine.ts` `AutofillEngine` | — |
| DropdownHandler | `extension/src/core/handlers/DropdownHandler.ts` | — |
| ReactInputHandler | `extension/src/core/handlers/ReactInputHandler.ts` | — |
| FileUploadHandler | `extension/src/core/handlers/FileUploadHandler.ts` | — |
| ValidationEngine | `extension/src/core/ValidationEngine.ts` | `backend/applyforge/services/validation.py` |
| CompanyAdapterRegistry | `extension/src/core/CompanyAdapterRegistry.ts` + `extension/src/adapters/*` | `backend/applyforge/services/adapters.py` `AdapterRegistry` |
| ApplicationAgent | **No class of that name.** Implemented by `BackgroundRouter` (`extension/src/background/router.ts`) orchestrating `PageEngine` + `SubmitGuard` (content script); the only agentic graph is the backend `AnswerGenerator` (LangGraph). See §4. | |
| ApplicationTracker | `extension/src/core/ApplicationTracker.ts` (API client + offline copy) | `backend/applyforge/services/applications.py` `ApplicationTracker` |
| DuplicateApplicationDetector | `extension/src/core/DuplicateApplicationDetector.ts` | `backend/applyforge/services/applications.py` `DuplicateApplicationDetector` |
| CacheManager | `extension/src/core/CacheManager.ts` (TTL over `chrome.storage`) | `backend/applyforge/cache.py` `CacheManager` (+ `RedisCache`, `InMemoryCache`, `NullCache`) |

Extra classes that carry the safety model: `ApprovalService` (`extension/src/core/ApprovalService.ts`), `SubmitGuard`
(`extension/src/core/SubmitGuard.ts`), `PageEngine` (`extension/src/core/PageEngine.ts`), `ApiClient`
(`extension/src/core/ApiClient.ts`), `HealthMonitor` (`extension/src/background/health.ts`), `SecretBox` +
`redact()` (`backend/applyforge/security.py`), `RateLimiter` (`backend/applyforge/ratelimit.py`), `AuditLogWriter`
(`backend/applyforge/services/audit.py`), `TemplateStore` (`backend/applyforge/services/templates.py`), `LLMProvider`
(`backend/applyforge/ai/llm.py`).

## 2. Extension classes (`extension/src/`)

Dependencies are constructor-injected so every class runs under vitest + jsdom without Chrome.

### 2.1 Detection
```ts
// core/JobDetector.ts
class JobDetector {
  constructor(registry: CompanyAdapterRegistry, extractor: JobExtractor)
  detect(url: string, doc: Document): DetectResult   // {platform, isJobPage, isApplicationForm, job}
}
// isJobPage = isApplicationForm || JSON-LD JobPosting || (non-generic adapter && title) || (title && job words in text)

// core/JobExtractor.ts
class JobExtractor {
  constructor(registry: CompanyAdapterRegistry)
  extract(url: string, doc: Document): JobInfo       // title<=300, company<=200, location<=200, description<=20000 chars
}
```

### 2.2 Adapters and registry
```ts
// adapters/base.ts
interface CompanyAdapter {
  readonly platform: Platform;                       // greenhouse|lever|workday|icims|linkedin|naukri|generic
  readonly fieldHints: Readonly<Record<string, FieldKey>>;   // keyed by lowercased name / id / data-automation-id
  detect(url: string, doc: Document): boolean;
  jobInfo(doc: Document): JobInfo;
  isApplicationForm(doc: Document): boolean;
  formRoot(doc: Document): ParentNode;
  nextButton(doc: Document): HTMLElement | null;
  submitButton(doc: Document): HTMLElement | null;
  confirmation(doc: Document): boolean;               // CONFIRMED regex or adapter selector
  captchaPresent(doc: Document): boolean;             // CAPTCHA_SELECTOR in core/dom.ts
}
abstract class BaseAdapter implements CompanyAdapter {
  protected abstract readonly hosts: RegExp;          // host match adds HOST_SCORE
  protected abstract readonly markers: readonly Marker[];   // [selector, weight]
  score(url: string, doc: Document): number;          // + 50 for <meta name="af-platform" content="...">
  detect(url, doc) { return this.score(url, doc) >= DETECT_THRESHOLD }
}
// GreenhouseAdapter, LeverAdapter, WorkdayAdapter, IcimsAdapter, LinkedInAdapter, NaukriAdapter, GenericAdapter

// core/CompanyAdapterRegistry.ts
class CompanyAdapterRegistry {
  constructor(adapters?: CompanyAdapter[], fallback: CompanyAdapter = new GenericAdapter())
  register(adapter: CompanyAdapter): void            // unshift: a registered adapter wins over the defaults
  resolve(url: string, doc: Document): CompanyAdapter // af-platform meta marker > first detect() true > generic
  byPlatform(platform: Platform): CompanyAdapter | undefined
  get platforms(): Platform[]
}
```
Default order: Workday, Lever, Greenhouse, iCIMS, LinkedIn, Naukri, then Generic. A throwing `detect()` is skipped.
`CAPTCHA_SELECTOR` = `[data-captcha], iframe[src*=captcha], .g-recaptcha, .h-captcha, .cf-turnstile, #px-captcha`
(invisible reCAPTCHA badges excluded).

### 2.3 Form analysis and classification
```ts
// core/FormAnalyzer.ts
type FieldKind = "text" | "textarea" | "select" | "radio" | "checkbox" | "combobox" | "file";
interface AnalyzedField { descriptor: FieldDescriptor; kind: FieldKind; element: HTMLElement; group?: HTMLInputElement[];
                          attrs: { id; name; automationId; autocomplete } }
class FormAnalyzer {
  constructor(doc: Document = document)
  analyze(adapter?: CompanyAdapter): AnalyzedField[]  // current step; shadow roots, same-origin iframes, groups
  get(fieldId: string): AnalyzedField | undefined
  fields(): AnalyzedField[]
}
function readValue(field: AnalyzedField): string
function formFingerprint(fields: AnalyzedField[], url = ""): string  // sha256(origin+path + sorted type|name|label|required|options)
function valuesHash(fields: AnalyzedField[]): string                 // sha256(sorted field_id=value)
```
`field_id` = the element's own unique `id`, else the group `name` for radio/checkbox, else `af-N`; stable across calls.
Invisible controls (honeypots such as off-screen or `display:none` inputs) and disabled controls are skipped; a hidden
file input counts when its visible upload button/label does.

```ts
// core/FieldClassifier.ts
interface Classification { key: FieldKey; confidence: number; reason: string }
class FieldClassifier {
  constructor(rules: readonly Rule[] = RULES)        // Rule = [FieldKey, RegExp], ordered, first match wins
  classify(field: FieldDescriptor, hints: Readonly<Record<string, FieldKey>> = {}): Classification
}   // precedence: adapter hint > label > name/id > placeholder; sensitive rules come first in RULES
```

### 2.4 Local mapping (offline)
```ts
// core/LocalFieldMapper.ts
const REVIEW_THRESHOLD = 0.75;
function needsReview(m: Pick<Mapping, "confidence" | "source" | "key">): boolean   // same rule as the backend
class LocalFieldMapper {
  constructor(classifier = new FieldClassifier(), today: () => Date = () => new Date())
  map(fields: FieldDescriptor[], profile: CandidateProfile, hints = {}): Mapping[]
  mapOne(field: FieldDescriptor, profile: CandidateProfile, hints = {}): Mapping
}
```
Sensitive keys: value only from `profile.explicit_answers[key]` (`source: "explicit"`), else `null` + review.
Free-text keys are never invented.

### 2.5 Autofill and handlers
```ts
// core/handlers/FieldHandler.ts
interface FillContext { file?: FileSpec; waitMs: number }
interface HandlerOutcome { ok: boolean; reason?: string; written?: string }
interface FieldHandler { readonly name: string; canHandle(f: AnalyzedField): boolean;
                         fill(f: AnalyzedField, value: MappingValue, ctx: FillContext): Promise<HandlerOutcome> }

// core/AutofillEngine.ts
class AutofillEngine {
  constructor(analyzer: FormAnalyzer, handlers?: FieldHandler[], options: { waitMs?: number; attacher?: FileAttacher } = {})
  fill(mappings: Mapping[], files: FilesInput = {}): Promise<FillResult>   // {filled: id[], skipped: {field_id, reason}[]}
}
function defaultHandlers(keyOf, attacher?): FieldHandler[]
// order: FileUploadHandler, RadioCheckboxHandler, DropdownHandler, AutocompleteHandler, ReactInputHandler
```
`AutofillEngine` never submits; it skips empty values, missing files, fields not on this step, duplicate mappings, and any
sensitive key whose `source !== "explicit"`.

| Handler | File | `canHandle` | Technique |
|---|---|---|---|
| `ReactInputHandler` | `core/handlers/ReactInputHandler.ts` | `text`, `textarea` | native value setter from the prototype, then `input`, `change`, `blur` so React/Vue state updates; `toIsoDate()` for date inputs; `chipsShow()` for chip inputs |
| `DropdownHandler` | `core/handlers/DropdownHandler.ts` | `select` | `closestOption()` (exact, alias, numeric range with unit days/years/lpa) then selects and dispatches `change` |
| `RadioCheckboxHandler` | `core/handlers/RadioCheckboxHandler.ts` | `radio`, `checkbox` | yes/no truthiness and option matching across the group |
| `AutocompleteHandler` | `core/handlers/AutocompleteHandler.ts` | `combobox` | types search terms, waits (poll 40 ms, up to `waitMs` 2.5 s) for `role=listbox/option`, clicks the best option |
| `FileUploadHandler` | `core/handlers/FileUploadHandler.ts` | `file` | decodes base64 `FileSpec`, checks `accept`, attaches with `DataTransfer` (`dataTransferAttacher`) |

### 2.6 Validation
```ts
// core/ValidationEngine.ts
class ValidationEngine {
  validate(fields: AnalyzedField[]): ValidationResult            // ok = no error-severity issue
  check(field: AnalyzedField): ValidationIssue[]                 // codes: required, invalid_email, invalid_phone,
}                                                                //   invalid_url, invalid_number, invalid_date, too_long,
                                                                 //   constraint (native validity), page_error (aria-invalid)
```

### 2.7 Page engine (content-script facade)
```ts
// core/PageEngine.ts
class PageEngine {
  constructor(deps: { doc?; url?: () => string; registry?; classifier?; autofill?: AutofillOptions; stepWaitMs? } = {})
  adapter(): CompanyAdapter; detect(): DetectResult; analyze(): FieldDescriptor[]
  fill(mappings: Mapping[], files?: FilesInput): Promise<FillResult>
  validate(): ValidationResult; mapLocal(fields, profile): Mapping[]
  snapshot(): PageSnapshot                                       // {fingerprint, valuesHash, jobUrl}
  nextStep(): Promise<StepResult>                                // refuses submit-like buttons; waits for fingerprint change
}
```

### 2.8 Approval and submit
```ts
// core/ApprovalService.ts
const APPROVAL_TTL_MS = 5 * 60 * 1000;
interface ApprovalClaims { aid: string; fp: string; vh: string; exp: number; nonce: string; ovr: boolean }
interface ExpectedState { fp: string; vh: string; aid?: string }
interface TokenVerifier { verify(token, expected): Promise<VerifyResult>; consume(token, expected): Promise<VerifyResult> }
class ApprovalService implements TokenVerifier {
  constructor(signer: Signer, store: KeyValueStore, clock: Clock = systemClock, ttlMs = APPROVAL_TTL_MS)
  issue(aid: string, fp: string, vh: string, overrideDuplicate = false): Promise<string>  // base64url(claims).HMAC-SHA256
  issueSync(...): string                                         // test hook only (JsHmacSigner)
  verify(token: string, expected: ExpectedState): Promise<VerifyResult>   // signature, exp, nonce unused, aid, fp, vh
  consume(token: string, expected: ExpectedState): Promise<VerifyResult>  // verify + record nonce (single use)
}
function sessionKeyProvider(store: KeyValueStore): () => Promise<Uint8Array>  // 32 random bytes in storage.session
// core/crypto.ts: WebCryptoHmacSigner (extension), JsHmacSigner (test hook), sha256Hex, safeEqual, base64url

// core/SubmitGuard.ts
interface SubmitGuardDeps { doc; adapter: () => CompanyAdapter; snapshot: () => PageSnapshot; verifier: TokenVerifier;
  duplicates: { isDuplicate(url): Promise<boolean> }; killSwitch: { isOn(): Promise<boolean> };
  onSubmitted?; confirmTimeoutMs? /* 10 000; test hook 8 000 */; pollMs? /* 250 */; sleep? }
class SubmitGuard {
  constructor(deps: SubmitGuardDeps)
  submit(token: string): Promise<SubmitResult>                   // {submitted, verified, reason}
}
```
`SubmitGuard.submit` order: in-flight lock → kill switch → token present → CAPTCHA → `verify` → duplicate (unless
`ovr`) → submit button found, visible, enabled → `form.checkValidity()` → re-snapshot equal → `consume` → one
`pointerClick(button, {allowSubmit: true})` → poll `confirmation()`. It is the only caller of `allowSubmit: true`
(enforced by `extension/tests/safety.test.ts`).

### 2.9 Tracking, duplicates, cache, API
```ts
// core/DuplicateApplicationDetector.ts
function normalizeJobUrl(url: string): string   // drop fragment + tracking params (utm_*, gh_src, lever-source, ...),
                                                //   sort query, strip trailing /apply|/application and slashes
const jobUrlHash = (url: string) => sha256Hex(normalizeJobUrl(url));
class DuplicateApplicationDetector {
  constructor(store: KeyValueStore, clock: Clock = systemClock)  // key "af.submitted" in chrome.storage.local
  isDuplicate(url): Promise<boolean>; markSubmitted(url): Promise<string>; forget(url): Promise<void>; count(): Promise<number>
}
// core/ApplicationTracker.ts
type CreateOutcome = { ok: true; application: TrackedApplication } | { ok: false; duplicate: true; existing_id: string };
class ApplicationTracker {
  constructor(api: ApiClient, store: KeyValueStore, clock: Clock = systemClock)   // key "af.applications", max 500
  create(input: ApplicationCreate): Promise<CreateOutcome>       // 409 -> duplicate; offline -> "local-..." + pending_sync
  setStatus(id: string, status: ApplicationStatus): Promise<TrackedApplication | undefined>
  list(status?: ApplicationStatus): Promise<TrackedApplication[]>  // remote + unsynced local; offline/401 -> local
}
// core/CacheManager.ts
class CacheManager {
  constructor(store: KeyValueStore, clock: Clock = systemClock, prefix = "af.cache.")
  get<T>(key): Promise<T | undefined>; set<T>(key, value, ttlMs: number | null): Promise<void>
  delete(key): Promise<void>; getOrSet<T>(key, ttlMs, compute: () => Promise<T>): Promise<T>
}
// core/ApiClient.ts
const DEFAULT_BASE_URL = "http://localhost:8000"; const API_TIMEOUT_MS = 8000;
class ApiError extends Error { status; detail; body }  class OfflineError extends Error {}
class ApiClient {
  constructor(deps: { baseUrl: () => string | Promise<string>; token: () => string | undefined | Promise<...>; fetchImpl?; timeoutMs? })
  ready(); login(email, password); getProfile(); putProfile(p); createJob(job); match(jobId);
  mapForm(platform, url, fields); answers(questions, jobId?); validate(fields, values);
  createApplication(a); listApplications(status?); patchApplication(id, status)
}
```

### 2.10 Background
```ts
// background/router.ts
function enforceMappingRules(mappings: Mapping[]): Mapping[]     // sensitive && source != explicit -> value null
function validateProfile(p: unknown): CandidateProfile           // import check (full_name, email required)
class BackgroundRouter {
  constructor(d: RouterDeps)   // {api, approvals, tracker, duplicates, settings, tabs, health, registry?, mapper?, now?}
  handlePanel(msg: PanelRequest): Promise<Reply<unknown>>        // detect|analyze|map|answers|fill|validate|next|review|
                                                                 //   approveAndSubmit|applications|settings.*|auth.*|profile.*|resume.set
  handleContent(msg: ContentToBackground, sender: Sender, extensionId: string): Promise<unknown>
}                                                                // af:approval.verify|consume, af:duplicate.check, af:kill.get
// background/settings.ts  SettingsStore(local, session): get/set, token/setToken (session), profile/setProfile,
//                         resume/setResume (local); validBackendUrl(): https://, or http://localhost|127.0.0.1 only
// background/health.ts    HealthMonitor(api, badge, intervalMs = 60_000): check/start/stop/current
// background/tabs.ts      TabBridge { activeTab(); send(tabId, msg) } -> ChromeTabBridge: sendMessage; on no answer,
//                         chrome.scripting.executeScript({files: ["content.js"]}) once, then resend.
//                         ChromeTabBridge({pinnedTabId}) is a test-only seam wired only in the e2e build (__AF_E2E__):
//                         sidepanel.html?tabId=N stores N in storage.session ("af.e2e.tabId") and activeTab() uses it.
```
Message protocol: `extension/src/shared/messages.ts` (`PanelRequest`, `ContentRequest`, `ContentToBackground`,
`Reply<T>`). The background answers panel requests only from extension pages (`sender.url` starts with the extension
origin) and content questions only from its own content scripts (`sender.id === chrome.runtime.id` with a tab).

Free-text answers (`sidepanel/store.ts`): after a **backend** mapping, `draftAnswers()` collects `answerQuestions(fields,
mappings)` — empty rows keyed `why_company`, `why_role`, `about_you`, `additional_info` (text or textarea) and `unknown`
textareas, never sensitive keys and never rows you edited — and sends `{type: "answers", jobId, questions}`. The router
drops any question whose key, or whose label re-classified by `FieldClassifier`, is sensitive, calls `POST /v1/answers`
(≤ 50 questions), and keeps only answers it asked for; offline / 401 / 403 → `{answers: [], offline: true}`.
`applyAnswers()` writes each non-empty text as `source: "llm"`, the backend's confidence, `needs_review: true`, cut to
`maxlength`; an empty answer leaves the row empty with "write it yourself". Rows stay editable (`applyEdit` makes them
`explicit`). Offline mapping never asks. The Fill screen also has a **Draft answers** button to ask again.

## 3. Backend classes (`backend/applyforge/`)

### 3.1 App, settings, dependencies
```python
# main.py
def create_app(settings: Settings | None = None, *, cache: CacheManager | None = None,
               llm_factory: Callable[..., Any] | None = None, clock: Callable[[], float] | None = None) -> FastAPI
def get_app() -> FastAPI          # uvicorn applyforge.main:get_app --factory
# config.py
class Settings(BaseSettings)      # env / .env; see .env.example; prod requires JWT_SECRET (>= 32) and FERNET_KEY
def get_settings() -> Settings    # lru_cache
# deps.py
async def current_user(request, creds, session) -> User                  # 401 on missing/invalid/expired JWT
async def rate_limited_user(request, user) -> User                       # RateLimiter "user:{id}"
async def rate_limited_ip(request) -> None                               # RateLimiter "ip:{host}" (auth routes)
async def resolve_llm(request, user, session) -> LLMContext              # user's Fernet key > env key
# db.py
class Database: __init__(url, echo=False); create_all(); drop_all(); ping() -> bool; dispose()
async def get_session(request) -> AsyncIterator[AsyncSession]
```

### 3.2 Classification and mapping
```python
# services/field_classifier.py
@dataclass(frozen=True)
class ClassifierResult: key: str; confidence: float; matched_on: str = ""; blocked_reason: str = ""
class FieldClassifier:
    LABEL, NAME, PLACEHOLDER = 0.95, 0.85, 0.8
    def classify(self, field: FieldDescriptor) -> ClassifierResult
# SECRET regex (passwords, OTP, SSN, Aadhaar, PAN, passport, bank/card, CAPTCHA, date of birth) -> blocked, never filled
# MARKETING regex on checkbox/radio/select -> blocked ("marketing opt-in: left for the user")
# NO_KEY regex (middle name, street, postal code, marital status, ...) -> unknown

# services/templates.py
def field_signature(platform: str, field: FieldDescriptor) -> str   # sha256(platform, label, name, type, options)[:40]
class TemplateStore:
    def __init__(self, cache: CacheManager, session: AsyncSession | None = None)
    async def get(self, platform: str, signature: str) -> tuple[str, float] | None   # Redis, then map_templates (hits += 1)
    async def put(self, platform, signature, key, confidence, source="llm") -> None  # never stores "unknown"
    async def invalidate_platform(self, platform: str) -> int

# services/mapper.py
LLM_MAX_CONFIDENCE = 0.7; TEMPLATE_MIN_LLM_CONFIDENCE = 0.6
def profile_value(key: str, profile: CandidateProfile, today: date | None = None) -> Any
class AIFieldMapper:
    def __init__(self, classifier=None, templates: TemplateStore | None = None, llm: LLMProvider | None = None,
                 llm_timeout: float = 20.0, today: date | None = None)
    async def map_fields(self, platform: str, fields: list[FieldDescriptor], profile: CandidateProfile
                         ) -> tuple[list[Mapping], bool]          # (mappings, template_hit)
```
Value shaping (`_shape`, `_choose`): checkbox booleans, option matching (`services/options.py`: `match_bool`,
`match_range` with `parse_days_range` / `parse_number_range`, `match_text` with city aliases), numbers, maxlength
(skills are cut at a comma; other keys refuse). Files and free-text keys return `value: null` + review with a reason.
`needs_review(key, source, confidence)` in `fieldkeys.py`: confidence < 0.75, source `llm`/`none`, or sensitive without
`explicit`.

### 3.3 Profile, resume, jobs, matching
```python
# services/profile_repo.py
class CandidateProfileRepository:
    def __init__(self, session: AsyncSession)
    async def get(self, user_id: str) -> CandidateProfile      # empty profile when none saved
    async def put(self, user_id: str, profile: CandidateProfile) -> CandidateProfile
# services/resume_parser.py
class ResumeFormatError(ValueError)                           # -> HTTP 415
def extract_text(data: bytes, filename: str = "", content_type: str = "") -> str   # pdf / docx / utf-8 text
def parse_resume_text(text: str, now: datetime | None = None) -> ParsedResume
class ResumeParser:
    def parse_bytes(self, data: bytes, filename: str = "", content_type: str = "") -> tuple[str, ParsedResume]
    def parse_text(self, text: str) -> ParsedResume
# services/job_service.py
def canonicalize_url(url: str) -> str; def url_hash(url: str) -> str     # sha256 of the canonical URL
class JobService:
    def __init__(self, session: AsyncSession, cache: CacheManager)
    async def upsert(self, user_id: str, data: JobIn) -> JobResult        # JobResult(job, cached)
    async def get(self, user_id: str, job_id: str) -> Job | None
# services/matcher.py
class Matcher:
    def match(self, profile_skills: list[str], job_text: str) -> MatchOut  # score = 100 * matched / required
```

### 3.4 Answer generation and LLM
```python
# ai/llm.py
class LLMError(Exception)
class LLMProvider(Protocol):
    name: str
    async def complete_json(self, system: str, user: str, schema: dict[str, Any], timeout: float) -> dict[str, Any]: ...
class StubProvider          # deterministic, offline; schema title "field_classification" | "answer_draft"
class GeminiProvider(_HTTPProvider); class OpenAIProvider(_ChatCompletionsProvider)
class AzureOpenAIProvider(_ChatCompletionsProvider); class UnavailableProvider   # every call raises LLMError
def build_provider(settings, api_key: str | None = None, transport: httpx.AsyncBaseTransport | None = None) -> LLMProvider
def parse_json_object(text: str) -> dict[str, Any]
# ai/guardrails.py
def scrub_contact(text: str) -> str          # emails, URLs, phone numbers removed before the LLM sees text
def truncate(text: str, max_chars: int | None) -> str
def check_answer(answer, facts, question, job_title, job_company, skills) -> list[str]   # issues -> draft blocked

# services/answer_generator.py
class AnswerState(TypedDict, total=False)    # question, profile, job, key, reason, facts, retrieved, draft, used,
                                             #   source, text, confidence, needs_review, grounding, path
class AnswerGenerator:
    def __init__(self, llm: LLMProvider, classifier: FieldClassifier | None = None, timeout: float = 20.0)
    async def run(self, question: Question, profile: CandidateProfile, job: dict | None = None) -> AnswerState
    async def answer(self, question: Question, profile: CandidateProfile, job: dict | None = None) -> AnswerOut
```
Graph (`StateGraph(AnswerState)`): `START → classify → (refuse | retrieve)`; `retrieve → (direct | draft | refuse)`;
`direct → guard`, `draft → guard`, `guard → score → END`; `refuse → END`. Sensitive and structured keys are refused.
`draft` calls the LLM with the top 8 facts (`rank_facts`, `TOP_K = 8`) and the job text (≤ 4 000 chars, contact details
scrubbed); on `LLMError` it falls back to an extractive answer from the top 2 facts. Confidence: profile 0.9, LLM with
cited facts 0.7, LLM without 0.45, fallback 0.4.

### 3.5 Validation, tracking, audit, cache, security
```python
# services/validation.py
class ValidationEngine:
    def validate(self, fields: list[FieldDescriptor], values: dict[str, Any]) -> list[Issue]
# codes: required, required_file (warning), invalid_email, invalid_phone, invalid_url, invalid_number, invalid_date,
#        maxlength, invalid_option, invalid_checkbox, unknown_field (warning)

# services/applications.py
class DuplicateApplication(Exception): existing_id: str
class ApprovalRequired(Exception)
class DuplicateApplicationDetector:
    def __init__(self, session: AsyncSession)
    async def find(self, user_id: str, job_url: str) -> Application | None
class ApplicationTracker:
    def __init__(self, session: AsyncSession, audit: AuditLogWriter)
    async def create(self, user_id: str, data: ApplicationIn) -> CreateResult   # (application, overridden)
    async def list(self, user_id: str, status: str | None = None) -> list[Application]
    async def get(self, user_id: str, app_id: str) -> Application | None
    async def set_status(self, app: Application, status: str) -> Application

# services/audit.py
class AuditLogWriter:
    def __init__(self, session: AsyncSession, request_id: str = "")
    def record(self, action, user_id, entity_type="", entity_id="", details=None) -> AuditLog   # details redacted

# services/adapters.py
ADAPTERS: dict[str, dict]   # workday, greenhouse, lever, ashby, smartrecruiters, icims, naukri, foundit, instahyre,
                            #   linkedin, indeed, generic
def detect_platform(url: str, declared: str = "") -> str
class AdapterRegistry:
    def __init__(self, cache: CacheManager)
    async def get(self, platform: str) -> dict[str, Any]       # cached af:v1:adapter:{platform} for 1 h

# cache.py
class CacheManager(ABC):    # get, set(key, value, ttl), delete, invalidate(prefix), incr(key, ttl), ping, close,
                            #   get_or_set(key, ttl, factory) -> (value, hit)
class RedisCache(CacheManager)      # from_url(url, timeout=0.5); every error -> warning log + default
class InMemoryCache(CacheManager)   # max 10 000 entries; dev/tests and rate-limit fallback
class NullCache(CacheManager)
def build_cache(redis_url: str | None, timeout: float = 0.5) -> CacheManager
# keys: af:v1:jd:{url_hash} 24 h | af:v1:adapter:{platform} 1 h | af:v1:resume:{sha256} 7 d |
#       af:v1:tpl:{platform}:{signature} 7 d | af:v1:rl:{subject}:{minute} 61 s

# ratelimit.py
class RateLimiter:
    def __init__(self, cache: CacheManager, limit: int, clock=time.time)
    async def hit(self, subject: str) -> RateDecision
    async def enforce(self, subject: str) -> RateDecision    # 429 + Retry-After + X-RateLimit-Limit

# security.py
def hash_password(password: str, *, n: int = 2**14) -> str             # scrypt$N$r$p$salt$hash
def verify_password(password: str, stored: str) -> bool               # constant-time compare
def create_access_token(subject, secret, ttl_seconds, issuer="applyforge", now=None) -> str   # HS256, typ=access, jti
def verify_access_token(token, secret, issuer="applyforge") -> dict   # requires exp, sub, iat, iss
class SecretBox: __init__(key: bytes); encrypt(plaintext) -> str; decrypt(token) -> str   # Fernet; DecryptionError
def redact(value: Any) -> Any                                         # emails, phones, PAN, Aadhaar, JWTs, API keys
```

## 4. "ApplicationAgent": how one application is orchestrated

There is no `ApplicationAgent` class. The behaviour the brief calls an agent is split on purpose so that no LLM ever holds
a tool that can submit:

| Responsibility | Implemented by |
|---|---|
| Step sequencing (detect → map → fill → review → approve → submit → track) | `BackgroundRouter` (`extension/src/background/router.ts`), driven by your clicks in the side panel |
| Page actions (read, fill, next step) | `PageEngine` in the content script |
| The one irreversible action | `SubmitGuard`, gated by `ApprovalService` |
| Reasoning over text | backend `AnswerGenerator` (LangGraph) and `AIFieldMapper._llm_classify`, both returning JSON only |

The LLM returns data (field keys, draft text); it never chooses or performs actions.

## 5. Application.status state machine

![State machine](diagrams/state-machine.png)

`draft | filled | approved | submitted | unverified | failed | withdrawn` (`fieldkeys.ApplicationStatus`, TS
`ApplicationStatus`).

| From | To | Trigger (code) |
|---|---|---|
| (new) | `approved` | your Approve click: `BackgroundRouter.approveAndSubmit` → `POST /v1/applications` with `approved_at` |
| (new) | `draft` | `POST /v1/applications` without `status` (API clients) |
| `approved` | `submitted` | `SubmitGuard` clicked and `confirmation()` became true → `PATCH` |
| `approved` | `unverified` | clicked, no confirmation within 10 s → `PATCH` |
| `approved` | `filled` | `SubmitGuard` refused before clicking (token void, CAPTCHA, form changed, button disabled) → `PATCH` (clears `approved_at`) |
| `filled` | `approved` | Approve again: the panel `POST`s again; the row is still open, so the backend updates the same row (new `approved_at`, fingerprint) — no 409, no duplicate warning |
| `unverified` | `submitted` / `failed` | `PATCH` after you check the site (no UI yet) |
| `approved` | `failed` | `PATCH` (API clients; no UI yet) |
| `failed` | `draft` | `PATCH` to retry (clears `approved_at`, so submitting needs a new Approve) |
| `draft` | `filled` / `approved` ; `filled` → `draft` | `PATCH` (API clients) |
| any (except `withdrawn`) | `withdrawn` | `PATCH`; `withdrawn` is final |

Server-side rules (`backend/applyforge/services/applications.py`):

* `PATCH` follows `ALLOWED_TRANSITIONS` (the table above). Anything else → `409 {"detail": "illegal status transition: a -> b",
  "from", "to", "allowed": [...]}` (`IllegalTransition`). Setting the current status again is a no-op (200).
* `submitted` needs `approved_at` → 422 `ApprovalRequired` (checked first, on `POST` and `PATCH`). Entering `approved`
  records `approved_at` (server time unless the `POST` gave one); `draft` and `filled` clear it.
* One row per (user, job URL hash). A `POST` for a job whose row is still open (`draft`, `filled`, `approved`, `failed`,
  `withdrawn`) updates that row in place (audit `application.update`; `failed`/`withdrawn` count as a new attempt). It
  is not transition-checked: it is a fresh start that carries the new approval.
* A `POST` for a `submitted` or `unverified` row → `409 duplicate`; `override_duplicate=true` re-opens it (`attempt + 1`,
  audit `application.override_duplicate`). These two states are the only ones that raise duplicate warnings, in the
  backend and in the extension (`DuplicateApplicationDetector` marks a job only when the click happened).
* Partial update: fields a `POST` omits (`company`, `title`, `platform`, `form_fingerprint`) keep their stored values.
* Offline, the extension's `ApplicationTracker.create` re-uses an open `local-...` record for the same (normalised) job URL.

## 6. Database schema (Alembic `backend/alembic/versions/0001_initial.py`)

JSON columns are JSONB on PostgreSQL. All ids are `uuid4().hex` strings except the two bigint identity tables.

| Table | Key columns | Constraints / indexes |
|---|---|---|
| `users` | `id` PK, `email`, `password_hash` (scrypt), `created_at` | unique `ix_users_email` |
| `candidate_profiles` | `user_id` PK/FK → users (cascade), `data` JSON, `updated_at` | one row per user |
| `resumes` | `id`, `user_id` FK, `filename`, `content_type`, `sha256`, `parsed` JSON, `created_at` | `ix_resumes_user_id`, `ix_resumes_sha256` |
| `jobs` | `id`, `user_id` FK, `url` (canonical), `url_hash`, `title`, `company`, `location`, `description`, `platform`, timestamps | unique `(user_id, url_hash)` `uq_jobs_user_url`; `ix_jobs_url_hash` |
| `applications` | `id`, `user_id` FK, `job_url`, `job_url_hash`, `company`, `title`, `platform`, `form_fingerprint`, `status`, `approved_at`, `attempt`, timestamps | unique `(user_id, job_url_hash)` `uq_applications_user_job`; `ix_applications_status` |
| `map_templates` | `id` bigint, `platform`, `field_signature`, `key`, `source`, `confidence`, `hits`, `updated_at` | unique `(platform, field_signature)`; **no user id, no values** (shared across users) |
| `answers` | `id`, `user_id` FK, `job_id` FK (set null), `field_id`, `question_hash`, `text`, `confidence`, `needs_review`, `grounding` JSON, `created_at` | `ix_answers_user_id` |
| `audit_log` | `id` bigint, `user_id` (nullable, no FK), `action`, `entity_type`, `entity_id`, `request_id`, `details` JSON (redacted), `created_at` | `ix_audit_log_user_id`, `ix_audit_log_created_at` |
| `api_keys` | `id`, `user_id` FK, `provider`, `encrypted_key` (Fernet), timestamps | unique `(user_id, provider)` |

Audit actions written today: `auth.register`, `auth.login_failed`, `profile.update`, `resume.upload`, `forms.map`,
`answers.generate`, `application.create`, `application.update`, `application.status`, `application.override_duplicate`,
`settings.llm_key`.

## 7. Extension storage keys

| Area | Key | Content |
|---|---|---|
| `chrome.storage.session` | `af.auth.token` | JWT access token |
| | `af.approval.key` | 32-byte HMAC key (base64url) |
| | `af.approval.used` | consumed nonces → expiry |
| `chrome.storage.local` | `af.settings` | `{backendUrl, killSwitch, signedInAs}` |
| | `af.profile` | CandidateProfile copy (offline mapping) |
| | `af.resume` | resume `FileSpec` `{name, type, base64}` |
| | `af.submitted` | job URL hash → `{at}` |
| | `af.applications` | up to 500 tracked applications (offline copy) |

`chrome.storage.session.setAccessLevel({accessLevel: "TRUSTED_CONTEXTS"})` keeps the session area away from content
scripts.
