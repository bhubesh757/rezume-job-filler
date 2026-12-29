"""Shared fixtures for the ApplyForge browser suite.

Everything runs against the synthetic forms in ../test-forms served from 127.0.0.1. No real site is contacted.
The engine under test is ../extension/dist-test/engine.iife.js (window.ApplyForge, see docs/CONTRACTS.md).
"""
from __future__ import annotations

import base64
import copy
import functools
import http.server
import os
import re
import threading
from pathlib import Path

import pytest
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
FORMS = ROOT / "test-forms"
ENGINE = ROOT / "extension" / "dist-test" / "engine.iife.js"
DIST = ROOT / "extension" / "dist"
CHROME = os.environ.get("APPLYFORGE_CHROME", "/opt/cft/chrome-linux64/chrome")
PLATFORMS = ("greenhouse", "lever", "workday", "icims", "linkedin", "naukri", "generic", "edge", "extension")


# ---------------------------------------------------------------- static server
class _QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):  # keep pytest output clean
        pass

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


@pytest.fixture(scope="session")
def base_url():
    handler = functools.partial(_QuietHandler, directory=str(FORMS))
    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    yield f"http://127.0.0.1:{httpd.server_address[1]}"
    httpd.shutdown()


# ---------------------------------------------------------------- browser
@pytest.fixture(scope="session")
def pw():
    with sync_playwright() as p:
        yield p


@pytest.fixture(scope="session")
def browser(pw):
    b = pw.chromium.launch(executable_path=CHROME, args=["--no-sandbox"])
    yield b
    b.close()


@pytest.fixture()
def page(browser):
    ctx = browser.new_context(viewport={"width": 1280, "height": 900})
    # Block anything that is not our local server, as a belt-and-braces guarantee.
    ctx.route(re.compile(r"^(?!http://127\.0\.0\.1:|data:|blob:|about:).*"), lambda r: r.abort())
    pg = ctx.new_page()
    pg.af_errors = []
    pg.on("pageerror", lambda e: pg.af_errors.append(str(e)))
    yield pg
    ctx.close()


@pytest.fixture(scope="session")
def engine_path():
    if not ENGINE.exists():
        pytest.skip(f"engine build missing: {ENGINE} (run the extension's build:test)")
    return ENGINE


# ---------------------------------------------------------------- synthetic data
SYNTHETIC_PROFILE = {
    "full_name": "Asha Synthetic",
    "first_name": "Asha",
    "last_name": "Synthetic",
    "email": "asha.synthetic@example.com",
    "phone": "+91 98765 43210",
    "current_location": "Bengaluru, Karnataka, India",
    "city": "Bengaluru",
    "country": "India",
    "preferred_locations": ["Bengaluru", "Hyderabad"],
    "linkedin_url": "https://www.linkedin.com/in/asha-synthetic-example",
    "github_url": "https://github.com/asha-synthetic-example",
    "portfolio_url": "https://asha.example.com",
    "current_company": "Example Systems Pvt Ltd",
    "current_title": "Software Engineer",
    "total_experience_years": 3.5,
    "skills": ["Python", "FastAPI", "React", "Kubernetes"],
    "target_roles": ["Backend Engineer", "SRE"],
    "education": [{"degree": "B.Tech Computer Science", "school": "Example Institute of Technology", "graduation_year": 2021}],
    "current_ctc_lpa": 12,
    "expected_ctc_lpa": "18",
    "notice_period_days": 30,
    "willing_to_relocate": True,
    "summary": "Backend engineer (synthetic test person) working on Python APIs and Kubernetes.",
    "explicit_answers": {},
}


@pytest.fixture()
def profile():
    """A synthetic candidate. No real person. explicit_answers is empty on purpose (sensitive keys must stay blank)."""
    return copy.deepcopy(SYNTHETIC_PROFILE)


SYNTHETIC_PDF = (
    b"%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
    b"2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    b"3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<<>>>>endobj\n"
    b"4 0 obj<</Length 58>>stream\nBT /F1 12 Tf 72 720 Td (Asha Synthetic - synthetic resume) Tj ET\nendstream endobj\n"
    b"trailer<</Root 1 0 R>>\n%%EOF\n"
)


@pytest.fixture()
def resume(tmp_path):
    """Synthetic resume.pdf written to a temp dir; returned in the fill() files format."""
    p = tmp_path / "resume.pdf"
    p.write_bytes(SYNTHETIC_PDF)
    return {"name": "resume.pdf", "type": "application/pdf", "base64": base64.b64encode(p.read_bytes()).decode()}


# ---------------------------------------------------------------- per-platform summary
def _platform_of(item) -> str:
    for p in PLATFORMS:
        if re.search(rf"(^|[\[_\-]){p}([\]_\-]|$)", item.name):
            return p
    m = re.search(r"test_([a-z]+)\.py", item.nodeid)
    if m and m.group(1) in PLATFORMS:
        return m.group(1)
    return "shared"


def pytest_collection_modifyitems(items):
    for it in items:
        it.user_properties.append(("platform", _platform_of(it)))


def pytest_terminal_summary(terminalreporter):
    counts: dict[str, dict[str, int]] = {}
    seen = set()
    for cat in ("passed", "failed", "skipped", "error", "xfailed", "xpassed"):
        for rep in terminalreporter.stats.get(cat, []):
            nodeid = getattr(rep, "nodeid", "")
            if (nodeid, cat) in seen or not nodeid:
                continue
            if cat == "passed" and rep.when != "call":
                continue
            seen.add((nodeid, cat))
            plat = dict(getattr(rep, "user_properties", [])).get("platform", "shared")
            counts.setdefault(plat, {}).setdefault(cat, 0)
            counts[plat][cat] += 1
    if not counts:
        return
    terminalreporter.write_sep("-", "ApplyForge results per platform")
    for plat in sorted(counts):
        c = counts[plat]
        terminalreporter.write_line(
            f"{plat:<11} passed={c.get('passed', 0)} failed={c.get('failed', 0)} skipped={c.get('skipped', 0)} "
            f"error={c.get('error', 0)} xfailed={c.get('xfailed', 0)} xpassed={c.get('xpassed', 0)}"
        )
