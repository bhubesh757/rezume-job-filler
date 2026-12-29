"""Builds docs/diagrams/seq-apply.svg/.png - one application: detect -> map -> fill -> review -> approve -> submit -> verify -> track.

Message names are the real ones: side panel PanelRequest types, content-script af:* messages, REST endpoints.
"""

from svgkit import AI, API, DATA, EXT, SITE, USER, WRITE, Canvas, outdir_from_argv

ACTORS = [
    ("You", USER),
    ("Side panel (React)", EXT),
    ("Background SW", EXT),
    ("Content script", EXT),
    ("Career page DOM", SITE),
    ("Backend API", API),
    ("LLM provider", AI),
    ("Postgres / Redis", DATA),
]
X0, STEP = 170, 345
XS = [X0 + i * STEP for i in range(len(ACTORS))]
A = {name.split(" ")[0].lower(): i for i, (name, _) in enumerate(ACTORS)}  # you, side, background, content, career, backend, llm, postgres

# (kind, from, to, text, arrow) ; kind: msg | ret | note ; arrow: flow | write | res | user
PHASES = [
    ("Detect", SITE, [
        ("msg", "you", "side", "click the toolbar icon (grants activeTab) -> Job: Read this page", "user"),
        ("msg", "side", "background", "{type: 'detect'}", "flow"),
        ("msg", "background", "content", "af:detect   (content.js injected on demand)", "flow"),
        ("msg", "content", "career", "JobDetector + JobExtractor read the DOM (read-only)", "flow"),
        ("ret", "content", "background", "{platform, isJobPage, isApplicationForm, job}", "res"),
        ("msg", "background", "backend", "POST /v1/jobs  -> {job_id, job_url_hash, cached}", "flow"),
        ("msg", "backend", "postgres", "upsert jobs (user, url_hash); JD cache af:v1:jd 24 h", "flow"),
        ("msg", "background", "backend", "POST /v1/match  -> {score, matched, missing}", "flow"),
    ]),
    ("Map", EXT, [
        ("msg", "side", "background", "{type: 'map'}", "flow"),
        ("msg", "background", "content", "af:analyze  -> FieldDescriptor[] (current step only)", "flow"),
        ("msg", "background", "backend", "POST /v1/forms/map {platform, url, fields}", "flow"),
        ("note", "backend", None, "AIFieldMapper: FieldClassifier rules -> TemplateStore (Redis 7 d, map_templates)", "flow"),
        ("msg", "backend", "llm", "only still-unknown fields: labels, no values", "flow"),
        ("ret", "backend", "background", "{mappings[], template_hit}  (backend down -> LocalFieldMapper, rules only)", "res"),
        ("note", "background", None, "enforceMappingRules: sensitive key without source 'explicit' -> value null", "flow"),
    ]),
    ("Fill", EXT, [
        ("ret", "side", "you", "rows: ok / review / missing; you edit any value (edit = explicit)", "res"),
        ("msg", "side", "background", "{type: 'fill', mappings}", "flow"),
        ("msg", "background", "content", "af:fill (+ resume FileSpec from storage.local)", "flow"),
        ("msg", "content", "career", "AutofillEngine handlers write values (never submit)", "write"),
        ("ret", "content", "background", "{filled[], skipped[{field_id, reason}]}", "res"),
        ("note", "content", None, "multi-step: af:next clicks Next/Continue only, never a submit control; repeat Map + Fill", "flow"),
    ]),
    ("Review", EXT, [
        ("msg", "side", "background", "{type: 'review'}", "flow"),
        ("msg", "background", "content", "af:snapshot, af:captcha, af:validate", "flow"),
        ("note", "background", None, "DuplicateApplicationDetector.isDuplicate(jobUrl)  (sha256, storage.local)", "flow"),
        ("ret", "background", "side", "{captcha, duplicate, validation, fingerprint} -> approveGate()", "res"),
    ]),
    ("Approve", USER, [
        ("msg", "you", "side", "click 'Approve & submit this application'", "user"),
        ("msg", "side", "background", "{type: 'approveAndSubmit', job, overrideDuplicate}", "flow"),
        ("note", "background", None, "re-check: kill switch, CAPTCHA, validation errors, duplicate", "flow"),
        ("msg", "background", "backend", "POST /v1/applications status=approved, approved_at  (409 = duplicate)", "flow"),
        ("msg", "backend", "postgres", "insert applications + audit_log 'application.create'", "write"),
        ("note", "background", None, "ApprovalService.issue(aid, fingerprint, valuesHash): HMAC, 5 min, single use", "flow"),
    ]),
    ("Submit", WRITE, [
        ("msg", "background", "content", "af:submit {token}", "flow"),
        ("ret", "content", "background", "af:approval.verify, af:duplicate.check, af:kill.get", "res"),
        ("note", "content", None, "SubmitGuard: no CAPTCHA, button enabled, form valid, snapshot unchanged", "flow"),
        ("ret", "content", "background", "af:approval.consume  (nonce recorded: token now void)", "res"),
        ("msg", "content", "career", "ONE click on adapter.submitButton()", "write"),
    ]),
    ("Verify", SITE, [
        ("msg", "content", "career", "poll adapter.confirmation() every 250 ms, up to 10 s", "flow"),
        ("ret", "content", "background", "{submitted, verified, reason}  (never retried)", "res"),
    ]),
    ("Track", DATA, [
        ("note", "background", None, "duplicates.markSubmitted(jobUrl)", "flow"),
        ("msg", "background", "backend", "PATCH /v1/applications/{id} status = submitted | unverified (not sent -> filled)", "flow"),
        ("msg", "backend", "postgres", "update applications + audit_log 'application.status'", "write"),
        ("ret", "background", "side", "result + applicationId; the Tracker screen lists it", "res"),
    ]),
]

ROW = 44
TOP = 230
rows = sum(len(p[2]) for p in PHASES)
H = TOP + rows * ROW + len(PHASES) * 18 + 190
c = Canvas(2900, H)
c.text(40, 55, "One application, end to end: detect -> map -> fill -> review -> approve -> submit -> verify -> track", 30, "bold")
c.text(40, 92, "Nothing is submitted until you click Approve; the approval token is bound to this form's fingerprint and values "
       "and is consumed by the single submit click.", 17, fill="#475569")

# phase bands first, then lifelines, then messages (so lines stay visible on the bands)
y = TOP
for phase, pal, steps in PHASES:
    h = len(steps) * ROW + 8
    fill, stroke = pal
    c.rect(20, y - 30, 2860, h, fill, stroke, 8, None, 1)
    c.raw(f'<rect x="20" y="{y - 30}" width="14" height="{h}" rx="4" fill="{stroke}"/>')
    c.text(44, y - 8, phase, 16, "bold", stroke)
    y += len(steps) * ROW + 18
for (name, pal), x in zip(ACTORS, XS, strict=True):
    c.box(x - 150, 120, 300, 64, name, [], pal, title_size=18, name=f"actor-{name}")
    c.line(x, 184, x, H - 150, "flow", dash=True, width=1.4, head=False)

y = TOP
n = 0
for phase, pal, steps in PHASES:
    for kind, src, dst, text, arrow in steps:
        n += 1
        xs = XS[A[src]]
        label = f"{n}  {text}"
        if kind == "note":
            w = len(label) * 14 * 0.56 + 30
            c.rect(xs - 20, y - 22, w, 30, "#fffbe6", "#a16207", 6, None, 1.2)
            c.text(xs - 6, y - 2, label, 14, "normal", "#713f12")
        else:
            xd = XS[A[dst]]
            sign = 1 if xd > xs else -1
            c.line(xs, y, xd - sign * 4, y, arrow, dash=(kind == "ret"), width=2.4)
            lx = min(xs, xd) + 12
            c.label(lx, y - 7, label, arrow, 14)
        y += ROW
    y += 18

# footer
fy = H - 120
c.text(40, fy, "Guarantees", 18, "bold", "#111827")
c.text(40, fy + 28, "* SubmitGuard is the only code that clicks a submit control (tests/safety.test.ts); it never retries; "
       "the token key lives in chrome.storage.session (TRUSTED_CONTEXTS).", 15, fill="#374151")
c.text(40, fy + 52, "* Sensitive questions (work authorization, sponsorship, EEO, criminal record, declarations, consent, age) "
       "are filled only from your explicit answers, checked in backend, background and AutofillEngine.", 15, fill="#374151")
c.text(40, fy + 76, "* /v1/answers (LangGraph AnswerGenerator) exists in the backend but the side panel does not call it yet: "
       "free-text questions are left for you to write.", 15, fill="#374151")
c.save(outdir_from_argv(), "seq-apply", 3200)
