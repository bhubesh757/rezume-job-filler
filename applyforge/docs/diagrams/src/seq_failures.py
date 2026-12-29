"""Builds docs/diagrams/seq-failures.svg/.png - five failure paths and how each one ends (nothing is retried blindly)."""

from svgkit import AI, API, DATA, EXT, HEALTH, SITE, USER, WRITE, Canvas, outdir_from_argv

COLS = [("What goes wrong", WRITE), ("Detected by", EXT), ("What ApplyForge does", API), ("What you see", USER),
        ("What is recorded", DATA)]
SCENARIOS = [
    ("1  Backend down", [
        ["API not running, network error,", "or no answer within 8 s", "(ApiClient AbortController)"],
        ["ApiClient throws OfflineError", "HealthMonitor pings /readyz every 60 s", "  -> toolbar badge 'OFF' (red)"],
        ["map: LocalFieldMapper, rules only, from the", "  profile in storage.local (also on 401/403)",
         "detect: no match score; sensitive rules still", "  enforced; tracker writes a local row"],
        ["mode 'offline', badge OFF", "free-text questions left empty for you", "no local profile -> 'Import your",
         "  profile JSON in Settings'"],
        ["application id 'local-...' with", "  pending_sync: true", "nothing is re-submitted later"],
    ]),
    ("2  LLM timeout / error", [
        ["LLM_TIMEOUT_SECONDS (20 s) passed,", "provider error, no key, or a", "non-JSON reply"],
        ["provider raises LLMError", "  (message never holds request text)", "UnavailableProvider when the key is missing"],
        ["map: rules + template results kept; unknown", "  fields -> key unknown, source none, review",
         "answers: extractive fallback from the top 2", "  profile facts, source rule, needs_review"],
        ["rows marked 'review' or 'missing'", "you type or edit those values", "request still returns 200"],
        ["no template learned (only LLM", "  answers with confidence >= 0.6", "  are stored as templates)"],
    ]),
    ("3  CAPTCHA on the page", [
        ["[data-captcha], iframe[src*=captcha],", ".g-recaptcha or .h-captcha present", "(also MFA / login walls: you)"],
        ["adapter.captchaPresent() in Review", "  (af:captcha), in approveAndSubmit", "  and again inside SubmitGuard"],
        ["Approve stays disabled; submit refused", "  before any click", "never solved, never bypassed, no CAPTCHA",
         "  service is called"],
        ["'A CAPTCHA is on the page. Complete it", "  yourself; ApplyForge never solves it.'", "then Re-check the page"],
        ["caught before approval: nothing", "refused by SubmitGuard after the", "  row exists: status -> 'filled'"],
    ]),
    ("4  Duplicate application", [
        ["same job again: URL normalized", "  (tracking params, fragment, /apply", "  and trailing slash removed)"],
        ["extension: DuplicateApplicationDetector", "  (sha256 list in storage.local)", "backend: unique (user_id, job_url_hash)",
         "  -> 409 {detail, existing_id}"],
        ["Approve blocked until you confirm", "with override: token carries ovr=true and", "  the backend re-opens the same row",
         "  (attempt + 1) instead of a second row"],
        ["'You already applied to this job from", "  this browser.'", "button: 'I know - allow applying again'"],
        ["audit_log", "  'application.override_duplicate'", "attempt counter on the existing row"],
    ]),
    ("5  Approval token void", [
        ["form or any answer changed after", "  Approve, token older than 5 min,", "  already used, or a forged signature"],
        ["ApprovalService.verify: signature, exp,", "  nonce, fingerprint, values hash", "SubmitGuard re-snapshots just",
         "  before consume"],
        ["refuse without clicking", "a consumed nonce is never accepted", "  again (single use, kept until expiry)"],
        ["reason, e.g. 'the answers changed since", "  you approved them'", "-> review, then Approve again"],
        ["status back to 'filled'", "  (PATCH /v1/applications/{id})", "new approval = new token"],
    ]),
]

X0, BW, GAP = 290, 470, 45
ROW_Y0, RH, RGAP = 200, 190, 24
H = ROW_Y0 + len(SCENARIOS) * (RH + RGAP) + 230
c = Canvas(2900, H)
c.text(40, 55, "Failure paths: each one stops safely, tells you why, and never retries a write", 30, "bold")
c.text(40, 92, "Columns read left to right. Red = what went wrong; the right-hand column is what ends up in the tracker "
       "or audit log.", 17, fill="#475569")

for i, (name, pal) in enumerate(COLS):
    x = X0 + i * (BW + GAP)
    c.rect(x, 130, BW, 44, pal[1], pal[1], 8)
    c.text(x + BW / 2, 159, name, 18, "bold", "#ffffff", "middle")

for r, (title, cells) in enumerate(SCENARIOS):
    y = ROW_Y0 + r * (RH + RGAP)
    c.rect(30, y, 2840, RH, "#f8fafc", "#cbd5e1", 12, None, 1)
    c.text(46, y + 34, title, 19, "bold", "#111827")
    for i, lines in enumerate(cells):
        x = X0 + i * (BW + GAP)
        pal = COLS[i][1]
        c.box(x, y + 12, BW, RH - 24, "", [], pal, name=f"{title}-{i}")
        for k, ln in enumerate(lines):
            c.text(x + 16, y + 44 + k * 24, ln, 15, fill="#1f2937")
            if len(ln) * 15 * 0.56 > BW - 26:
                c.warnings.append(f"too wide: {ln}")
        if i < len(cells) - 1:
            c.line(x + BW + 2, y + RH / 2, x + BW + GAP - 4, y + RH / 2, "fail" if i == 0 else "flow")

fy = ROW_Y0 + len(SCENARIOS) * (RH + RGAP) + 20
c.box(30, fy, 1400, 170, "Other guarded cases", [
    "Redis down -> every cache call is bypassed with a warning log; /readyz reports cache 'degraded' and stays 200",
    "Too many requests -> 429 with Retry-After (60/min per user, per IP on /v1/auth/*)",
    "Submitted but no confirmation within 10 s -> status 'unverified', no second click: check the site",
    "Kill switch on (Settings) -> nothing is ever submitted",
], HEALTH, line_size=15)
c.box(1470, fy, 1400, 170, "Where each rule lives", [
    "extension/src/core/SubmitGuard.ts, ApprovalService.ts, DuplicateApplicationDetector.ts, ApiClient.ts",
    "extension/src/background/router.ts (approveAndSubmit, enforceMappingRules), health.ts",
    "backend/applyforge/ai/llm.py (LLMError), services/mapper.py, answer_generator.py,",
    "services/applications.py (409, approved_at), cache.py (bypass), ratelimit.py (429)",
], AI, line_size=15)
_ = SITE
c.save(outdir_from_argv(), "seq-failures", 3200)
