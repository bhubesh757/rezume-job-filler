"""Builds docs/diagrams/hld-components.svg/.png - the 16 ApplyForge services (numbers match docs/HLD.md)."""

from svgkit import AI, API, DATA, EXT, EXTERNAL, HEALTH, SITE, WRITE, Canvas, outdir_from_argv

c = Canvas(2800, 1640)
c.text(40, 55, "ApplyForge high-level components: 16 services in 4 layers (numbers match docs/HLD.md)", 30, "bold")
c.text(40, 92, "Extension does page work and holds the approval key; backend does profile, mapping, answers and tracking; "
       "Redis is an optional cache; PostgreSQL is the system of record.", 17, fill="#475569")

# ---------- lane A: career site ----------
c.lane("Career site", 130, 180, SITE, w=2190)
c.box(110, 150, 1390, 140, "Career site tab: job page + application form (untrusted DOM)", [
    "Greenhouse, Lever, Workday (multi-step), iCIMS (iframe), LinkedIn Easy Apply, Naukri, any other site (generic adapter)",
    "text, select, radio, checkbox, ARIA combobox, file input, React-controlled inputs, shadow DOM, same-origin iframes",
    "Read by the content script; written only with values you reviewed; the submit control is clicked once, by SubmitGuard",
], SITE)
c.box(1540, 150, 330, 140, "CAPTCHA / MFA / login", ["never solved or bypassed", "submit refused while present", "you complete it yourself"], WRITE)
c.box(1910, 150, 290, 140, "Synthetic replicas", ["test-forms/: fake companies", "only place tests submit", "(mock, in-page)"], EXTERNAL, dash="8 6")

# ---------- lane B: extension ----------
c.lane("Chrome extension (MV3)", 330, 510, EXT, w=2190)
c.box(110, 350, 600, 160, "Background service worker", [
    "BackgroundRouter: panel requests + content-script questions",
    "ApiClient (8 s timeout, Bearer JWT), HealthMonitor (/readyz 60 s)",
    "ApprovalService: HMAC key in chrome.storage.session only",
    "SettingsStore: backend URL, kill switch; JWT in session",
], EXT, n=2)
c.box(770, 350, 480, 160, "Extension UI (side panel)", [
    "React 19 + Zustand: Job, Fill, Review,",
    "Tracker, Settings screens",
    "your edit = explicit answer (source explicit)",
    "Approve button gated: required, CAPTCHA, dup",
], EXT, n=1)
c.box(1310, 350, 420, 160, "Tracker client", [
    "ApplicationTracker: API + offline copy",
    "  (pending_sync until the backend has it)",
    "DuplicateApplicationDetector:",
    "  sha256(normalized job URL), storage.local",
], EXT, n=12, name="tracker-client")
c.box(1790, 350, 410, 160, "Adapter registry", [
    "CompanyAdapterRegistry (client side):",
    "workday, lever, greenhouse, icims,",
    "linkedin, naukri; generic = fallback",
    "fieldHints, next/submit, confirmation",
], EXT, n=10, name="adapter-client")

# content script container (drawn by hand so the inner boxes are not flagged as overlaps)
c.rect(110, 550, 2090, 270, "#ffffff", "#16a34a", 12, "10 6", 2)
c.raw('<circle cx="132" cy="574" r="16" fill="#16a34a"/>')
c.text(132, 580, "3", 15, "bold", "#ffffff", "middle")
c.text(156, 581, "Content script (injected on demand via activeTab + scripting): PageEngine", 17, "bold", "#111827")
c.text(900, 581, "runs inside the career-site tab; reads and writes the DOM; asks the background before it may submit", 14,
       fill="#475569")
c.box(130, 600, 350, 200, "Job detection", [
    "JobDetector + JobExtractor",
    "adapter jobInfo, JSON-LD, meta tags",
    "-> platform, isJobPage,",
    "   isApplicationForm, job info",
    "-> POST /v1/jobs, /v1/match",
], EXT, n=4)
c.box(510, 600, 440, 200, "Form analysis", [
    "FormAnalyzer: current step only; shadow",
    "DOM, same-origin iframes, radio/checkbox",
    "groups, comboboxes, hidden file inputs",
    "FieldClassifier: adapter hints > label > name",
    "formFingerprint + valuesHash (SHA-256)",
], EXT, n=5)
c.box(980, 600, 400, 200, "AutofillEngine", [
    "handlers, first match wins:",
    "FileUploadHandler (DataTransfer)",
    "RadioCheckboxHandler, DropdownHandler",
    "AutocompleteHandler (type, pick option)",
    "ReactInputHandler (native setter+events)",
], EXT)
c.box(1410, 600, 320, 200, "Validation (client)", [
    "ValidationEngine:",
    "required, email, phone,",
    "url, number, date, maxlength,",
    "native validity, aria-invalid",
    "errors block Approve",
], EXT, n=11, name="validation-client")
c.box(1760, 600, 420, 200, "SubmitGuard (only writer)", [
    "the ONLY code that clicks submit",
    "token verify + consume via background",
    "refuses: CAPTCHA, duplicate, kill switch,",
    "changed form/values, expired token",
    "one click, no retry, then verify (10 s)",
], WRITE)

# ---------- lane C: backend ----------
c.lane("Backend API (FastAPI)", 860, 430, API, w=2190)
c.box(110, 880, 450, 170, "Auth & secrets", [
    "JWT HS256 (JWT_SECRET), scrypt passwords",
    "Fernet-encrypted LLM keys (FERNET_KEY)",
    "rate limit 60/min per user + per IP (429)",
    "audit_log rows, PII-redacted details",
], API, n=16)
c.box(600, 880, 400, 170, "Candidate profile", [
    "CandidateProfileRepository",
    "one JSON profile per user",
    "explicit_answers: sensitive keys only",
    "GET / PUT /v1/profile, seed CLI",
], API, n=7)
c.box(1040, 880, 400, 170, "Resume parsing", [
    "ResumeParser: PDF (pypdf), DOCX, text",
    "skills, emails, phones, education,",
    "links, experience years",
    "parse cached 7 d by content sha256",
], API, n=8)
c.box(1480, 880, 340, 170, "Job + match", [
    "JobService: canonical URL,",
    "sha256 hash, JD cached 24 h",
    "Matcher: skill overlap score",
    "POST /v1/jobs, /v1/match",
], API)
c.box(1860, 880, 340, 170, "Adapter registry", [
    "AdapterRegistry +",
    "detect_platform(url): 12",
    "platforms by host name",
    "metadata cached 1 h",
], API, n=10, name="adapter-server")
c.box(110, 1080, 500, 190, "AI field mapping", [
    "AIFieldMapper: rules -> template -> LLM",
    "FieldClassifier blocks secrets, marketing opt-ins",
    "TemplateStore: field signature -> key (no values)",
    "sensitive keys only from explicit_answers",
    "LLM confidence capped at 0.7 -> needs_review",
], AI, n=6)
c.box(650, 1080, 500, 190, "Answer generation", [
    "AnswerGenerator (LangGraph StateGraph):",
    "classify -> retrieve -> direct | draft",
    "  -> guard -> score   (or refuse)",
    "facts only from your profile; guard blocks",
    "invented names, numbers, contact details",
], AI, n=9)
c.box(1190, 1080, 420, 190, "LLM provider abstraction", [
    "LLMProvider.complete_json(...)",
    "Stub | Gemini | OpenAI | Azure OpenAI",
    "your Fernet key wins over the env key",
    "any failure -> LLMError -> rules result",
    "  + needs_review (never blocks a fill)",
], AI, n=13)
c.box(1650, 1080, 250, 190, "Validation", [
    "ValidationEngine",
    "required, formats,",
    "options, maxlength",
    "POST /v1/validate",
], API, n=11, name="validation-server")
c.box(1940, 1080, 260, 190, "Tracker", [
    "ApplicationTracker",
    "unique user+URL hash",
    "-> 409 duplicate",
    "submitted needs",
    "  approved_at",
], WRITE, n=12, name="tracker-server")

# ---------- lane D: data + external ----------
c.lane("Data + external", 1310, 190, DATA, w=2190)
c.box(110, 1330, 590, 150, "Redis 7 (CacheManager)", [
    "af:v1:jd 24 h | adapter 1 h | resume 7 d | tpl 7 d",
    "af:v1:rl:{subject}:{minute} rate-limit windows",
    "down -> bypass + warn log; no request fails",
], DATA, n=14)
c.box(740, 1330, 480, 150, "PostgreSQL 16 (system of record)", [
    "users, candidate_profiles, resumes, jobs,",
    "applications, map_templates, answers,",
    "audit_log, api_keys  (Alembic 0001_initial)",
], DATA, n=15)
c.box(1260, 1330, 440, 150, "LLM providers (external)", [
    "Gemini, OpenAI, Azure OpenAI over HTTPS",
    "JSON-only replies; optional (stub default)",
    "contact details scrubbed before sending",
], EXTERNAL, dash="8 6")
c.box(1740, 1330, 460, 150, "Observability", [
    "/healthz, /readyz (DB required, cache optional)",
    "/metrics (Prometheus), JSON logs",
    "X-Request-ID on every response",
], HEALTH)

# ---------- arrows (letters explained in the legend) ----------
def tag(x, y, s, kind="flow"):
    c.raw(f'<circle cx="{x}" cy="{y}" r="13" fill="#ffffff" stroke="{ {"flow": "#334155", "res": "#2563eb", "write": "#dc2626"}[kind] }" stroke-width="2"/>')
    c.text(x, y + 5, s, 14, "bold", {"flow": "#334155", "res": "#2563eb", "write": "#dc2626"}[kind], "middle")


c.line(770, 430, 712, 430)                       # a panel -> background
tag(741, 405, "a")
c.line(380, 510, 380, 548)                       # b background -> content
tag(355, 530, "b")
c.line(520, 550, 520, 512, "res", dash=True)     # c content -> background (SubmitGuard questions)
tag(545, 530, "c", "res")
c.line(1272, 550, 1272, 292)                     # d read DOM
c.line(1292, 292, 1292, 548, "write")            # d write values / one click
tag(1282, 320, "d")
c.path("M110,470 L86,470 L86,965 L108,965")      # e background -> backend
tag(86, 760, "e")
c.line(360, 1270, 360, 1328)                     # f mapping -> Redis/templates
tag(385, 1300, "f")
c.line(900, 1270, 900, 1328)                     # f answers/tracker -> Postgres
tag(925, 1300, "f")
c.line(2070, 1270, 2070, 1300, "write", head=False)
c.path("M2070,1300 L1205,1300 L1205,1328", "write")
c.line(1400, 1270, 1400, 1328, "flow", dash=True)  # g LLM
tag(1425, 1300, "g")

# ---------- right column ----------
X = 2250
c.box(X, 130, 520, 430, "Legend", [], EXTERNAL, name="legend")
ly = 190
for (fill, col), lab in [(SITE, "career site (untrusted)"), (EXT, "Chrome extension"), (API, "backend API"),
                         (AI, "AI services (rules first, LLM last)"), (DATA, "data stores"), (WRITE, "changes the world")]:
    c.rect(X + 20, ly - 15, 30, 18, col, col, 4)
    c.text(X + 62, ly, lab, 15)
    ly += 30
for s in ["a  panel -> background: runtime.sendMessage",
          "b  background -> tab: tabs.sendMessage af:*",
          "c  content -> background: token verify/",
          "   consume, duplicate check, kill switch",
          "d  read fields / write values, one click",
          "e  HTTPS JSON, Authorization: Bearer JWT",
          "f  SQLAlchemy async session / CacheManager",
          "g  provider REST call, JSON schema reply"]:
    c.text(X + 20, ly, s, 14)
    ly += 22

c.box(X, 580, 520, 520, "Non-functional targets", [
    "Safety: no submit without your click; sensitive",
    "  answers only from your explicit answers",
    "Latency: map p95 < 1.5 s rules/template path;",
    "  LLM path bounded by LLM_TIMEOUT_SECONDS (20 s)",
    "Availability: backend down -> rules-only",
    "  mapping in the extension (badge OFF)",
    "Redis down -> cache bypass, API still serves",
    "Privacy: PII redacted in audit/logs; LLM sees",
    "  no email/phone; keys Fernet-encrypted",
    "Limits: body 6 MiB, upload 5 MiB, 300 fields,",
    "  50 questions, 60 req/min per user",
    "Single user = laptop; 10k users = 2-4 api",
    "  pods + managed Postgres + Redis (HLD sec. 6)",
    "Observability: /metrics, request id, JSON logs",
    "Tests: synthetic forms only; no live sites",
], HEALTH, name="nfr")
c.box(X, 1120, 520, 380, "Trust boundaries", [
    "1 web page DOM: untrusted text. Labels and",
    "  job text are data, never instructions",
    "  (prompt says so; guard re-checks output)",
    "2 content script: same tab as the page, so",
    "  it never holds the approval key or JWT",
    "3 background + side panel: trusted extension",
    "  contexts; storage.session TRUSTED_CONTEXTS",
    "4 backend: JWT on every /v1 call except auth",
    "5 LLM provider: gets labels + profile facts",
    "  with contact details scrubbed",
    "6 Postgres/Redis: private compose network",
], WRITE, name="trust")

c.text(40, 1550, "Main path: 1 side panel -> 2 background -> 3 content script (4 detect, 5 analyze) -> e backend (6 map, 9 answers*) "
       "-> 1 review -> your Approve click -> SubmitGuard -> 12 tracker.", 17, "bold", "#111827")
c.text(40, 1582, "* /v1/answers is implemented and tested in the backend; the side panel does not call it yet "
       "(free-text questions are left for you).", 15, fill="#475569")
c.text(40, 1608, "Numbers 10, 11 and 12 appear twice: each has a client half in the extension and a server half in the backend.",
       15, fill="#475569")
c.save(outdir_from_argv(), "hld-components", 3200)
