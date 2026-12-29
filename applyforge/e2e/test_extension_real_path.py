"""True end-to-end: the e2e build of the extension (extension/dist-e2e) + the real FastAPI backend + synthetic forms.

Route under test (the same one a person uses, minus the toolbar click):
  side panel page (opened in a tab) -> chrome.runtime message -> background service worker -> ApiClient -> backend
                                                                -> chrome.scripting injects content.js -> PageEngine
  Approve -> background issues the approval token -> content script SubmitGuard -> one click -> confirmation.

Test-only seam (dist-e2e only, compiled out of dist/): the e2e manifest adds host access to http://127.0.0.1/* so
chrome.scripting can inject without the toolbar gesture (activeTab), and `sidepanel.html?tabId=N` pins the panel's target
tab, because a panel opened in a tab would otherwise target itself. See docs/TESTING.md.

Synthetic data only: the profile is backend/seed/candidate_profile.example.json (a made-up person), the forms are local
replicas, the backend uses SQLite in a temp dir and the stub LLM. Nothing leaves 127.0.0.1.
"""
from __future__ import annotations

import base64
import hashlib
import json
import os
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request

import pytest

from conftest import CHROME, ROOT, SYNTHETIC_PDF

DIST_E2E = ROOT / "extension" / "dist-e2e"
DIST = ROOT / "extension" / "dist"
BACKEND = ROOT / "backend"
SEED_PROFILE = BACKEND / "seed" / "candidate_profile.example.json"
EMAIL = "asha.e2e@example.com"
PASSWORD = "synthetic-pass-123"


# ------------------------------------------------------------------ helpers
def extension_id_for(path) -> str:
    """Chrome's id for an unpacked extension: sha256 of its absolute path, first 32 hex digits mapped 0-f -> a-p."""
    digest = hashlib.sha256(os.path.realpath(path).encode()).hexdigest()[:32]
    return "".join(chr(ord("a") + int(c, 16)) for c in digest)


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def _api(base: str, method: str, path: str, body=None, token: str | None = None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(base + path, data=data, method=method)
    req.add_header("Content-Type", "application/json")
    if token:
        req.add_header("Authorization", f"Bearer {token}")
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            raw = r.read()
            return r.status, (json.loads(raw) if raw else None)
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read() or b"null")


def send(panel, req: dict):
    """What the side panel's store does: chrome.runtime.sendMessage(req) from the extension page."""
    reply = panel.evaluate("req => chrome.runtime.sendMessage(req)", req)
    assert reply is not None, f"no reply to {req['type']}"
    return reply


def ok(panel, req: dict):
    reply = send(panel, req)
    assert reply["ok"], f"{req['type']} failed: {reply}"
    return reply["data"]


def tab_message(panel, tab_id: int, msg: dict):
    """A message straight to the content script (as only the extension can send)."""
    return panel.evaluate("([id, m]) => chrome.tabs.sendMessage(id, m)", [tab_id, msg])


# ------------------------------------------------------------------ fixtures
@pytest.fixture(scope="module")
def backend(tmp_path_factory):
    """The real backend (uvicorn), SQLite temp DB, stub LLM, a synthetic user with the example profile."""
    tmp = tmp_path_factory.mktemp("backend")
    port = _free_port()
    env = {
        **os.environ,
        "APP_ENV": "test",
        "DATABASE_URL": f"sqlite+aiosqlite:///{tmp}/e2e.db",
        "REDIS_URL": "",
        "AUTO_CREATE_TABLES": "true",
        "LLM_PROVIDER": "stub",
        "JWT_SECRET": "e2e-test-secret-not-for-production-0123456789",
        "CORS_EXTENSION_IDS": extension_id_for(DIST_E2E),
        "RATE_LIMIT_PER_MIN": "1000",
        "LOG_LEVEL": "WARNING",
    }
    log = open(tmp / "uvicorn.log", "w")
    proc = subprocess.Popen(
        [sys.executable, "-m", "uvicorn", "applyforge.main:get_app", "--factory", "--host", "127.0.0.1", "--port", str(port)],
        cwd=BACKEND, env=env, stdout=log, stderr=subprocess.STDOUT,
    )
    base = f"http://127.0.0.1:{port}"
    try:
        deadline = time.time() + 30
        while True:
            try:
                if _api(base, "GET", "/readyz")[0] == 200:
                    break
            except OSError:
                pass
            if proc.poll() is not None or time.time() > deadline:
                log.flush()
                pytest.fail("backend did not start:\n" + (tmp / "uvicorn.log").read_text()[-3000:])
            time.sleep(0.2)
        assert _api(base, "POST", "/v1/auth/register", {"email": EMAIL, "password": PASSWORD})[0] == 201
        status, tok = _api(base, "POST", "/v1/auth/token", {"email": EMAIL, "password": PASSWORD})
        assert status == 200
        profile = json.loads(SEED_PROFILE.read_text())
        assert _api(base, "PUT", "/v1/profile", profile, tok["access_token"])[0] == 200
        yield {"url": base, "token": tok["access_token"], "profile": profile}
    finally:
        proc.terminate()
        try:
            proc.wait(10)
        except subprocess.TimeoutExpired:
            proc.kill()
        log.close()


@pytest.fixture()
def ext(pw, tmp_path):
    if not (DIST_E2E / "manifest.json").exists():
        pytest.skip(f"e2e extension build missing: {DIST_E2E} (run `npm run build:e2e` in extension/)")
    try:
        ctx = pw.chromium.launch_persistent_context(
            str(tmp_path / "profile"), executable_path=CHROME, headless=False,
            args=["--headless=new", "--no-sandbox", f"--disable-extensions-except={DIST_E2E}", f"--load-extension={DIST_E2E}"])
    except Exception as e:  # pragma: no cover - environment specific
        pytest.skip(f"cannot launch Chrome with extensions here: {e}")
    try:
        sws = ctx.service_workers or [ctx.wait_for_event("serviceworker", timeout=15000)]
        sw = sws[0]
        ext_id = sw.url.split("/")[2]
        yield ctx, sw, ext_id
    finally:
        ctx.close()


def open_panel(ctx, sw, ext_id, form_page, backend):
    """Open the form, then the side panel page pinned to the form's tab; sign in and save the resume through it."""
    tabs = sw.evaluate("async () => (await chrome.tabs.query({})).map(t => ({id: t.id, url: t.url}))")
    tab_id = next(t["id"] for t in tabs if t["url"] == form_page.url)
    panel = ctx.new_page()
    errors: list[str] = []
    panel.on("pageerror", lambda e: errors.append(str(e)))
    panel.goto(f"chrome-extension://{ext_id}/sidepanel.html?tabId={tab_id}")
    panel.wait_for_selector("text=ApplyForge")
    panel.wait_for_function("async () => (await chrome.storage.session.get('af.e2e.tabId'))['af.e2e.tabId'] > 0")
    ok(panel, {"type": "settings.set", "settings": {"backendUrl": backend["url"]}})
    assert ok(panel, {"type": "auth.login", "email": EMAIL, "password": PASSWORD})["signedInAs"] == EMAIL
    resume = {"name": "resume.pdf", "type": "application/pdf", "base64": base64.b64encode(SYNTHETIC_PDF).decode()}
    assert ok(panel, {"type": "resume.set", "file": resume}) is True
    assert ok(panel, {"type": "health"})["online"] is True
    panel.af_errors = errors
    return panel, tab_id


def backend_applications(backend):
    status, apps = _api(backend["url"], "GET", "/v1/applications", token=backend["token"])
    assert status == 200
    return apps


# ------------------------------------------------------------------ tests
def test_extension_e2e_build_is_separate_from_production():
    for d in (DIST, DIST_E2E):
        if not (d / "manifest.json").exists():
            pytest.skip(f"build missing: {d}")
    prod = json.loads((DIST / "manifest.json").read_text())
    e2e = json.loads((DIST_E2E / "manifest.json").read_text())
    assert "http://127.0.0.1/*" not in prod["host_permissions"]
    assert "http://127.0.0.1/*" in e2e["host_permissions"]
    assert "127.0.0.1:*" not in prod["content_security_policy"]["extension_pages"]
    prod_code = "".join(p.read_text() for p in DIST.rglob("*.js"))
    assert "af.e2e.tabId" not in prod_code, "the e2e tab seam leaked into the production build"
    assert "af.e2e.tabId" in "".join(p.read_text() for p in DIST_E2E.rglob("*.js"))


def test_extension_real_path_greenhouse(ext, base_url, backend):
    ctx, sw, ext_id = ext
    assert extension_id_for(DIST_E2E) == ext_id, "CORS_EXTENSION_IDS was computed for another id"
    form = ctx.new_page()
    form.goto(f"{base_url}/greenhouse/apply.html")
    form.wait_for_load_state("load")
    panel, tab_id = open_panel(ctx, sw, ext_id, form, backend)

    # Job screen -> "Read this page": detect through the injected content script, job + match from the backend
    panel.click("text=Read this page")
    card = panel.wait_for_selector("[data-testid=job-card]")
    assert "greenhouse" in card.inner_text()
    panel.wait_for_selector("[data-testid=match]")

    # "Map the form": backend /v1/forms/map, then /v1/answers drafts the free-text question
    panel.click("text=Map the form")
    panel.wait_for_selector("[data-testid=fill-summary]")
    why_id = "job_application_answers_attributes_5_text_value"
    why_row = panel.wait_for_selector(f"[data-testid=row-{why_id}] .badge-llm", timeout=15000)
    assert why_row.inner_text() == "AI"
    row = panel.locator(f"[data-testid=row-{why_id}]")
    assert row.get_attribute("data-status") == "review"
    assert "AI draft" in row.inner_text()
    drafted = row.locator(".value").inner_text()
    assert drafted.strip() and drafted != "empty"
    # sensitive rows stay empty and flagged
    gender = panel.locator("[data-testid=row-job_application_gender]")
    assert gender.get_attribute("data-status") == "review" and "empty" in gender.inner_text()

    # the person answers the one required choice that is not in the profile, in the panel
    heard = panel.locator("[data-testid=row-job_application_answers_attributes_2_answer_selected_options_attributes_0_question_option_id]")
    if heard.get_attribute("data-status") == "missing":
        heard.locator("text=Edit").click()
        heard.locator("select").select_option("LinkedIn")
        heard.locator("text=Save").click()

    # "Fill the page": background -> content script -> engine writes the values
    panel.click("text=Fill the page")
    panel.wait_for_selector("text=/Filled \\d+ field/")
    prof = backend["profile"]
    assert form.input_value("#first_name") == prof["first_name"]
    assert form.input_value("#last_name") == prof["last_name"]
    assert form.input_value("#email") == prof["email"]
    assert form.input_value(f"#{why_id}") == drafted[:1000]
    assert form.evaluate("() => document.querySelector('#resume').files[0]?.name") == "resume.pdf"
    assert form.input_value("#job_application_answers_attributes_4_boolean_value") != ""  # explicit sponsorship answer
    assert form.input_value("#job_application_gender") in ("", "Select One")
    assert form.evaluate("() => window.__afState || {}").get("job_application[first_name]") == prof["first_name"]

    # submit is refused without an approval token (straight to the content script, as only the extension can)
    for token in ("", "forged.token"):
        r = tab_message(panel, tab_id, {"type": "af:submit", "token": token})
        assert r["ok"] and r["data"]["submitted"] is False, r
    assert form.evaluate("() => window.__afSubmitCount") == 0
    assert backend_applications(backend) == []

    # Review -> Approve & submit (the person's click)
    panel.click("text=Review & approve")
    approve = panel.locator("button.approve")
    panel.wait_for_function("() => !document.querySelector('button.approve').disabled", timeout=15000)
    approve.click()
    result = panel.wait_for_selector("[data-testid=submit-result]", timeout=20000)
    assert result.inner_text() == "Submitted and confirmed."
    form.wait_for_selector("#af-confirmation")
    assert form.evaluate("() => window.__afSubmitCount") == 1

    apps = backend_applications(backend)
    assert len(apps) == 1
    assert apps[0]["status"] == "submitted" and apps[0]["approved_at"] and apps[0]["platform"] == "greenhouse"
    assert apps[0]["company"] and apps[0]["attempt"] == 1
    assert panel.af_errors == []


def test_extension_real_path_workday_multistep(ext, base_url, backend):
    ctx, sw, ext_id = ext
    form = ctx.new_page()
    form.goto(f"{base_url}/workday/apply.html")
    form.wait_for_load_state("load")
    panel, tab_id = open_panel(ctx, sw, ext_id, form, backend)

    def step():
        return form.evaluate("() => window.__wdStep()")

    def store():
        return form.evaluate("() => window.__wdStore")

    def pick(aid, label):
        form.click(f'[data-automation-id="{aid}"]')
        form.click(f'[role=listbox] [role=option][data-automation-label="{label}"]')

    def map_and_fill():
        mapped = ok(panel, {"type": "map"})
        assert mapped["mode"] == "backend"
        filled = ok(panel, {"type": "fill", "mappings": mapped["mappings"]})
        return mapped, filled

    def advance(expected):
        r = ok(panel, {"type": "next"})
        assert r["moved"] is True and step() == expected, (r, step())

    detected = ok(panel, {"type": "detect"})
    assert detected["detect"]["platform"] == "workday" and detected["detect"]["isApplicationForm"] is True
    job = detected["detect"]["job"]
    assert detected["jobId"]

    prof = backend["profile"]
    map_and_fill()
    s = store()
    assert s.get("firstName") == prof["first_name"] and s.get("email") == prof["email"]
    assert s.get("country") == "India"
    if not s.get("phoneDeviceType"):
        pick("phone-device-type", "Mobile")
    form.check('[data-automation-id="previousWorker-no"]')   # the person
    advance(2)

    map_and_fill()
    s = store()
    assert s.get("company") == prof["current_company"] and s.get("resume") == "resume.pdf"
    advance(3)

    mapped, _ = map_and_fill()
    s = store()
    # explicit answers from the profile are used; nothing else sensitive is guessed
    assert s.get("workAuthorization") == "Yes" and s.get("sponsorship") == "No"
    assert all(m["source"] == "explicit" for m in mapped["mappings"] if m["key"] in ("work_authorization", "requires_sponsorship"))
    if not s.get("noticePeriod"):
        pick("noticePeriodDropdown", "30 days")
    advance(4)

    mapped, filled = map_and_fill()
    s = store()
    assert not s.get("gender") and not s.get("ethnicity") and not s.get("veteranStatus")
    assert not form.is_checked('[data-automation-id="agreementCheckbox"]'), "consent ticked by the extension"
    form.check('[data-automation-id="agreementCheckbox"]')   # only the person ticks this
    advance(5)

    # Review step: next never submits; submit without approval is refused
    assert ok(panel, {"type": "next"})["moved"] is False and step() == 5
    r = tab_message(panel, tab_id, {"type": "af:submit", "token": "forged.token"})
    assert r["data"]["submitted"] is False
    assert form.evaluate("() => window.__afSubmitCount || 0") == 0

    # kill switch on: the approval is refused before any token is issued
    ok(panel, {"type": "settings.set", "settings": {"killSwitch": True}})
    refused = ok(panel, {"type": "approveAndSubmit", "overrideDuplicate": False,
                         "job": {"url": job["url"], "title": job["title"], "company": job["company"], "platform": "workday"}})
    assert refused["submitted"] is False and "kill switch" in refused["reason"]
    ok(panel, {"type": "settings.set", "settings": {"killSwitch": False}})

    review = ok(panel, {"type": "review"})
    assert review["captcha"] is False and review["validation"]["ok"] is True and review["duplicate"] is False
    res = ok(panel, {"type": "approveAndSubmit", "overrideDuplicate": False,
                     "job": {"url": job["url"], "title": job["title"], "company": job["company"], "platform": "workday"}})
    assert res["submitted"] is True and res["verified"] is True, res
    assert form.evaluate("() => window.__afSubmitCount") == 1
    assert form.evaluate("() => window.__afSubmitted.termsAccepted") is True

    apps = [a for a in backend_applications(backend) if a["platform"] == "workday"]
    assert len(apps) == 1 and apps[0]["status"] == "submitted" and apps[0]["id"] == res["applicationId"]

    # the same job again is now a duplicate: refused without the person's override
    again = ok(panel, {"type": "approveAndSubmit", "overrideDuplicate": False,
                       "job": {"url": job["url"], "title": job["title"], "company": job["company"], "platform": "workday"}})
    assert again["submitted"] is False and again.get("duplicate") is True
    assert form.evaluate("() => window.__afSubmitCount") == 1
    assert panel.af_errors == []
