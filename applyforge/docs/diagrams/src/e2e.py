"""Builds docs/diagrams/end-to-end.svg/.png - the ApplyForge end-to-end architecture image."""
import sys, pathlib, html
import cairosvg

W, H = 2600, 1960
out = []
def a(s): out.append(s)
def t(x, y, s, size=15, w="normal", fill="#1f2937", anchor="start", style=""):
    a(f'<text x="{x}" y="{y}" font-family="Inter, DejaVu Sans, sans-serif" font-size="{size}" font-weight="{w}" fill="{fill}" text-anchor="{anchor}" {style}>{html.escape(s)}</text>')
def rect(x, y, w, h, fill, stroke, rx=10, dash=None, sw=2):
    d = f' stroke-dasharray="{dash}"' if dash else ""
    a(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{rx}" fill="{fill}" stroke="{stroke}" stroke-width="{sw}"{d}/>')

LANES = [  # name, y, h, fill, stroke
 ("1  Career site", 150, 210, "#eef6ff", "#3b82f6"),
 ("2  Chrome extension (MV3)", 370, 420, "#f0fdf4", "#16a34a"),
 ("3  Backend API (FastAPI)", 800, 330, "#fff7ed", "#ea580c"),
 ("4  AI layer", 1140, 200, "#faf5ff", "#9333ea"),
 ("5  Data", 1350, 170, "#f1f5f9", "#475569"),
]
a(f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}">')
a('<defs>')
for name, col in [("flow","#334155"),("write","#dc2626"),("res","#2563eb")]:
    a(f'<marker id="m{name}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="{col}"/></marker>')
a('</defs>')
rect(0,0,W,H,"#ffffff","#ffffff",0)
t(40, 55, "ApplyForge: read the page, fill from your profile, you review, you click Approve, then one guarded step submits", 30, "bold")
t(40, 92, "Shared id: application_id (UUID) ties job, form fingerprint, field map, approval token, submission and tracker row together.", 17, fill="#475569")
t(40, 118, "Built here: extension + backend + adapters + synthetic test forms. Not deployed. Nothing is ever submitted on a real company site by tests. No CAPTCHA/MFA bypass.", 17, fill="#475569")

for name, y, h, fill, stroke in LANES:
    rect(30, y, 2000, h, fill, stroke, 14)
    a(f'<rect x="30" y="{y}" width="42" height="{h}" rx="12" fill="{stroke}"/>')
    t(56, y+h/2, name, 17, "bold", "#ffffff", "middle", f'transform="rotate(-90 56 {y+h/2})"')

def box(n, x, y, w, h, title, lines, color="#ffffff", stroke="#334155", write=False, dash=None):
    st = "#dc2626" if write else stroke
    rect(x, y, w, h, "#fff1f2" if write else color, st, 10, dash, 3 if write else 2)
    if n:
        a(f'<circle cx="{x+22}" cy="{y+24}" r="16" fill="{st}"/>')
        t(x+22, y+30, str(n), 16, "bold", "#fff", "middle")
    t(x+(46 if n else 14), y+30, title, 17, "bold", "#991b1b" if write else "#111827")
    for i, l in enumerate(lines):
        t(x+14, y+56+i*21, l, 14, fill="#374151")

def arrow(x1, y1, x2, y2, kind="flow", dash=False, label=None, lx=None, ly=None):
    col = {"flow":"#334155","write":"#dc2626","res":"#2563eb"}[kind]
    d = ' stroke-dasharray="8 6"' if dash else ""
    a(f'<path d="M{x1},{y1} L{x2},{y2}" stroke="{col}" stroke-width="2.6" fill="none" marker-end="url(#m{kind})"{d}/>')
    if label:
        t(lx if lx else (x1+x2)/2+6, ly if ly else (y1+y2)/2-6, label, 13, "bold", col)

# lane 1
box(1, 100, 170, 390, 170, "Job page detected", ["Greenhouse, Lever, Workday, iCIMS,", "LinkedIn Easy Apply, Naukri, generic", "URL + DOM signature match", "read-only: nothing typed yet"], "#ffffff", "#3b82f6")
box(None, 560, 170, 560, 170, "Application form (DOM)", ["text, select, radio, checkbox, combobox,", "file input, React-controlled inputs,", "multi-step pages (Workday: Next / Back)", "CAPTCHA / MFA / login wall = STOP, hand to you"], "#ffffff", "#3b82f6")
box(12, 1190, 170, 400, 170, "Submit + verify", ["click the adapter's own submit button", "only with a valid approval token", "verify: confirmation text or URL", "no retry if unverified -> 'check it'"], write=True)
box(None, 1640, 170, 370, 170, "Synthetic replica forms", ["test-forms/: 7 platforms, fake people", "Playwright fills + mock submit", "only place tests ever submit", "optional, test only"], "#ffffff", "#64748b", dash="8 6")

# lane 2
box(2, 100, 390, 360, 180, "JobDetector + JobExtractor", ["content script, per-platform adapter", "title, company, location, JD text", "job_url_hash = sha256(canonical URL)", "-> POST /v1/jobs"], "#ffffff", "#16a34a")
box(4, 490, 390, 380, 180, "FormAnalyzer + FieldClassifier", ["label / aria / name / placeholder", "type, required, options, maxlength", "rules first -> canonical key + score", "form_fingerprint = hash(field sigs)"], "#ffffff", "#16a34a")
box(7, 900, 390, 400, 180, "AutofillEngine", ["ReactInputHandler: native setter + events", "DropdownHandler, Radio/Checkbox,", "Autocomplete (type, wait, pick option)", "FileUploadHandler (DataTransfer resume)"], "#ffffff", "#16a34a")
box(8, 1330, 390, 330, 180, "ValidationEngine", ["required filled? length? format?", "unknown required -> BLOCK submit", "low confidence -> yellow highlight", "re-read DOM after fill"], "#ffffff", "#16a34a")
box(9, 1690, 390, 320, 180, "Review screen (side panel)", ["React + Zustand", "every field: value, source,", "confidence, edit in place", "sensitive answers: you choose"], "#ffffff", "#16a34a")
box(10, 1330, 600, 330, 170, "Your Approve click", ["one click per application", "token = HMAC(app_id + fingerprint", "+ values hash), expires 5 min", "page or values change -> void"], "#fff7d6", "#d97706")
box(11, 900, 600, 400, 170, "SubmitGuard (only writer)", ["background SW checks token, then", "tells content script to submit", "re-checks: same fingerprint, no", "CAPTCHA, not a duplicate, kill switch off"], write=True)
box(None, 100, 600, 770, 170, "Background service worker", ["auth: device token in chrome.storage.session (never local)", "API client with retry + timeout 8 s; offline -> rules-only mode", "permissions: activeTab, scripting, storage, sidePanel;", "host access asked per site (optional_host_permissions)"], "#ffffff", "#16a34a")

# lane 3
box(3, 100, 820, 330, 150, "Job + match service", ["POST /v1/jobs, /v1/match", "skills overlap, missing skills", "JD cached in Redis 24 h"], "#ffffff", "#ea580c")
box(5, 460, 820, 380, 150, "AIFieldMapper  POST /v1/forms/map", ["rules -> template cache -> LLM", "structured JSON out, validated", "never maps sensitive fields by guess"], "#ffffff", "#ea580c")
box(6, 870, 820, 400, 150, "AnswerGenerator  POST /v1/answers", ["grounded only in profile + resume", "confidence + needs_review flag", "length limits; no legal declarations"], "#ffffff", "#ea580c")
box(13, 1300, 820, 360, 150, "ApplicationTracker", ["POST /v1/applications", "DuplicateApplicationDetector", "audit log row for every submit"], write=True)
box(None, 1690, 820, 320, 150, "Profile + resume", ["CandidateProfileRepository", "ResumeParser (PDF/DOCX/txt)", "values from your seed config"], "#ffffff", "#ea580c")
box(None, 100, 990, 1100, 120, "Cross-cutting", ["JWT auth (HS256 via env secret), Fernet-encrypted LLM keys, Pydantic input validation, Redis rate limit 60/min,", "PII redaction in logs, audit_log table, /healthz + /readyz, Prometheus /metrics, request id on every call"], "#ffffff", "#ea580c")
box(None, 1230, 990, 780, 120, "Company Adapter Registry (shared contract)", ["detect(url, dom) -> platform; fields(); next_step(); submit_button(); confirmation()", "metadata cached in Redis 1 h; generic adapter is the fallback"], "#ffffff", "#ea580c")

# lane 4
box(None, 100, 1160, 640, 160, "LangGraph map + answer graph", ["classify -> retrieve profile facts -> draft -> guard -> score", "guard rejects invented employers, degrees, years, salary", "timeout 10 s; on error -> rules-only result + needs_review"], "#ffffff", "#9333ea")
box(None, 770, 1160, 600, 160, "LLM provider abstraction", ["Gemini | OpenAI | Azure OpenAI | Stub (tests)", "picked by env LLM_PROVIDER; keys server-side only", "JSON schema output, temperature 0.2"], "#ffffff", "#9333ea")
box(None, 1400, 1160, 610, 160, "Guardrails", ["sensitive keys (EEO, disability, veteran, visa, criminal,", "salary, legal consent) never generated: stored", "explicit answer or ask you"], "#ffffff", "#9333ea")

# lane 5
box(None, 100, 1370, 900, 130, "PostgreSQL (SQLAlchemy + Alembic)", ["users, candidate_profiles, resumes, jobs, applications(unique user+job_url_hash),", "field_mappings, answers, audit_log, api_keys(encrypted)"], "#ffffff", "#475569")
box(None, 1030, 1370, 980, 130, "Redis (CacheManager)", ["jd:{hash} 24h | adapter:{platform} 1h | resume_parse:{sha} 7d | maptpl:{platform}:{fp} 7d (keys only, no values)", "rl:{user}:{minute} rate limit | down -> bypass cache, never fail a request"], "#ffffff", "#475569")

# arrows main path
arrow(290, 340, 290, 390, label="1->2")
arrow(460, 480, 490, 480)
arrow(280, 570, 280, 600)
arrow(265, 770, 265, 820, label="2->3 job")
arrow(650, 770, 650, 820, label="4->5 fields")
arrow(1070, 770, 1070, 820, kind="res", dash=True, label="6 answers back", lx=1080)
arrow(870, 480, 900, 480)
arrow(1300, 480, 1330, 480)
arrow(1660, 480, 1690, 480)
arrow(1850, 570, 1660, 650, label="9->10")
arrow(1330, 690, 1300, 690, label="token", lx=1300, ly=592)
arrow(1100, 600, 1300, 340, kind="write", label="11 submit", lx=1130, ly=585)
arrow(1450, 340, 1470, 820, kind="write", label="12->13 record", lx=1480, ly=600)
arrow(650, 970, 450, 1160, kind="flow", dash=True)
arrow(1070, 970, 1000, 1160, kind="flow", dash=True)
arrow(1480, 970, 600, 1370, kind="write")
arrow(840, 1110, 1300, 1370, kind="flow", dash=True, label="cache read/write", lx=1010, ly=1300)

# right column: health, failures, legend
X = 2060
box(None, X, 150, 510, 230, "Health checks", ["H1 backend: /healthz liveness, /readyz pings", "   Postgres + Redis; Docker healthcheck 10 s", "H2 extension: background SW pings /readyz", "   every 60 s; red badge + rules-only mode", "   if the backend is unreachable", "Either side alone still tells you"], "#ffffff", "#0f766e")
box(None, X, 400, 510, 560, "Failure paths (never silently retry a write)", [
 "Backend down -> local rules mapping, no AI,", "   review screen still works, submit allowed", "LLM timeout/error -> rules result, needs_review", "Unknown required field -> submit blocked,", "   field shown red, you type it", "CAPTCHA / MFA / login wall -> stop, tell you", "Duplicate (same job hash) -> warn, needs", "   a second explicit click", "Page/values changed after approve -> token", "   void, review again", "Submit unverified -> status 'unverified',", "   no second click, you check the site", "Redis down -> bypass cache, warn in logs", "Rate limited -> 429 + Retry-After", "Adapter not matched -> generic adapter,", "   assisted fill only, you click Next"], "#ffffff", "#dc2626")
box(None, X, 980, 510, 520, "Legend", [], "#ffffff", "#334155")
ly = 1040
for col, lab in [("#3b82f6","Career site"),("#16a34a","Chrome extension"),("#ea580c","Backend API"),("#9333ea","AI layer"),("#475569","Data stores")]:
    rect(X+20, ly-14, 30, 18, col, col, 4); t(X+62, ly, lab, 14); ly += 28
for kind, lab, dash in [("flow","main flow / reads",False),("write","writes: submit, DB rows (red)",False),("res","results back",True),("flow","dashed = read-only or optional",True)]:
    col = {"flow":"#334155","write":"#dc2626","res":"#2563eb"}[kind]
    d = ' stroke-dasharray="8 6"' if dash else ""
    a(f'<path d="M{X+20},{ly-5} L{X+60},{ly-5}" stroke="{col}" stroke-width="3"{d} marker-end="url(#m{kind})"/>'); t(X+72, ly, lab, 14); ly += 28
for l in ["Red boxes change the world. SubmitGuard is the", "only thing that submits; the tracker is the only", "DB writer for applications.", "Auth: extension -> API with a short JWT;", "LLM keys live only in backend env / encrypted DB.", "MCP: not used at runtime (no agent gets a", "write tool; the LLM only returns JSON)."]:
    t(X+20, ly, l, 14); ly += 22

# footer
t(40, 1560, "Main path for one application: 1 detect  2 extract job  3 match  4 analyze form  5 map fields  6 generate answers  7 autofill  8 validate  9 review  10 you approve  11 guarded submit  12 verify  13 track", 17, "bold", "#111827")
t(40, 1592, "Choices made for you: FastAPI + Postgres + Redis backend (your prompt), React + Zustand extension built on rezume-job-filler's MV3 code, rules before LLM, stub LLM in tests.", 15, fill="#475569")
t(40, 1618, "Tested only on synthetic replica forms of each platform. Live company sites are not claimed to work until tested there.", 15, fill="#475569")
a('</svg>')
svg = "\n".join(out).replace(f'height="{H}"', 'height="1650"', 1).replace(f'viewBox="0 0 {W} {H}"', f'viewBox="0 0 {W} 1650"')
outdir = pathlib.Path(sys.argv[1])
(outdir / "end-to-end.svg").write_text(svg)
cairosvg.svg2png(bytestring=svg.encode(), write_to=str(outdir / "end-to-end.png"), output_width=3600)
print("ok")
