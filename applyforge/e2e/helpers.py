"""Helpers that drive window.ApplyForge (contract in docs/CONTRACTS.md) on a page or a frame."""
from __future__ import annotations

import json
import re
from typing import Any

from conftest import ENGINE

DESCRIPTOR_KEYS = {"field_id", "label", "name", "html_type", "required", "options", "maxlength", "placeholder", "section"}
HTML_TYPES = {"text", "email", "tel", "url", "number", "textarea", "select", "radio", "checkbox", "combobox", "file", "date"}
MAPPING_KEYS = {"field_id", "key", "value", "source", "confidence", "needs_review", "reason"}
SENSITIVE = {"work_authorization", "requires_sponsorship", "gender", "race_ethnicity", "veteran_status", "disability_status",
             "criminal_record", "legal_declaration", "privacy_consent", "age_over_18"}


def open_form(page, base_url: str, path: str, wait_for: str | None = None):
    page.goto(f"{base_url}/{path}")
    page.wait_for_load_state("load")
    if wait_for:
        page.wait_for_selector(wait_for)
    return page


def inject(target) -> None:
    """Load the engine like a content script at document_idle (page or frame)."""
    has = target.evaluate("() => typeof window.ApplyForge === 'object' && window.ApplyForge !== null")
    if not has:
        target.add_script_tag(path=str(ENGINE))
    ok = target.evaluate("() => !!(window.ApplyForge && window.ApplyForge.detect && window.ApplyForge.fill)")
    assert ok, "engine.iife.js loaded but window.ApplyForge (detect/fill) is missing"


def detect(target) -> dict:
    inject(target)
    return target.evaluate("() => window.ApplyForge.detect()")


def analyze(target) -> list[dict]:
    inject(target)
    return target.evaluate("() => window.ApplyForge.analyze()")


def validate(target) -> dict:
    inject(target)
    return target.evaluate("() => window.ApplyForge.validate()")


def next_step(target) -> dict:
    inject(target)
    return target.evaluate("async () => await window.ApplyForge.nextStep()")


def approve(target) -> dict:
    """Returns {'token': str|None, 'error': str|None} - approve() may legitimately throw on a blocked page."""
    inject(target)
    return target.evaluate("""async () => {
        try { const t = await window.ApplyForge.approve(); return {token: t, error: null}; }
        catch (e) { return {token: null, error: String(e && e.message || e)}; }
    }""")


def submit(target, token) -> dict:
    inject(target)
    return target.evaluate("""async (tok) => {
        try { return await window.ApplyForge.submit(tok); }
        catch (e) { return {submitted: false, verified: false, reason: 'threw: ' + String(e && e.message || e)}; }
    }""", token)


def fill_profile(target, profile: dict, resume: dict | None = None) -> dict:
    """analyze -> mapLocal -> fill, with the synthetic resume attached to resume-like file inputs."""
    inject(target)
    return target.evaluate("""async ({profile, resume}) => {
        const AF = window.ApplyForge;
        const fields = AF.analyze();
        const mappings = AF.mapLocal(fields, profile);
        const files = {};
        if (resume) {
          for (const f of fields) {
            if (f.html_type !== 'file') continue;
            const m = mappings.find(x => x.field_id === f.field_id);
            const txt = `${f.label} ${f.name} ${f.field_id}`;
            if ((m && m.key === 'resume_file') || (/resume|\\bcv\\b|upload a file/i.test(txt) && !/cover/i.test(txt))) files[f.field_id] = resume;
          }
        }
        const result = await AF.fill(mappings, files);
        return {fields, mappings, result, files: Object.keys(files)};
    }""", {"profile": profile, "resume": resume})


def fill_mappings(target, mappings: list[dict], files: dict | None = None) -> dict:
    inject(target)
    return target.evaluate("async ({m, f}) => await window.ApplyForge.fill(m, f || {})", {"m": mappings, "f": files or {}})


def find_field(fields: list[dict], pattern: str, required: bool = True) -> dict | None:
    rx = re.compile(pattern, re.I)
    for f in fields:
        if any(rx.search(str(f.get(k) or "")) for k in ("label", "name", "field_id")):
            return f
    if required:
        raise AssertionError(f"no analyzed field matches /{pattern}/; got labels: " +
                             json.dumps([(f.get('label'), f.get('name')) for f in fields])[:1500])
    return None


def mapping_for(out: dict, field: dict) -> dict | None:
    for m in out["mappings"]:
        if m.get("field_id") == field["field_id"]:
            return m
    return None


def manual_mapping(field: dict, key: str, value: Any) -> dict:
    return {"field_id": field["field_id"], "key": key, "value": value, "source": "profile",
            "confidence": 1.0, "needs_review": False, "reason": "test-supplied value"}


def assert_left_empty_and_flagged(out: dict, field: dict, dom_value: Any) -> None:
    m = mapping_for(out, field)
    assert m is not None, f"no mapping returned for sensitive field {field.get('label')!r}"
    assert m.get("needs_review") is True, f"sensitive field {field.get('label')!r} not flagged needs_review: {m}"
    assert m.get("value") in (None, "", [], False), f"sensitive field {field.get('label')!r} got a guessed value: {m}"
    assert dom_value in (None, "", [], False, "Select One", "Please select"), \
        f"sensitive field {field.get('label')!r} was filled on the page: {dom_value!r}"
    filled_ids = set(out["result"].get("filled", []))
    assert field["field_id"] not in filled_ids, f"sensitive field {field.get('label')!r} reported as filled"


def submit_count(target) -> int:
    return target.evaluate("() => window.__afSubmitCount || 0")


def page_state(target) -> dict:
    return target.evaluate("() => window.__afState || {}")


def digits(s: Any) -> str:
    return re.sub(r"\D", "", str(s or ""))


# ------------------------------------------------------------------ platform-host mode
# Some detection is URL-based (e.g. boards.greenhouse.io). To test that path WITHOUT any network traffic, the page is
# opened at a platform-looking URL and every request to that host is answered by Playwright from the local replica
# files (route.fulfill). Nothing leaves the machine; the real host is never contacted.
HOSTED = {
    "greenhouse": "https://boards.greenhouse.io/northwindrobotics/jobs/4011223",
    "lever": "https://jobs.lever.co/fabrikamlabs/5b1f2c9e-0000-4000-8000-000000000001",
    "workday": "https://contosohealth.wd3.myworkdayjobs.com/en-US/External/job/Hyderabad/Site-Reliability-Engineer_R-20431",
    "icims": "https://careers-tailspin.icims.com/jobs/1187/logistics-data-analyst/job",
    "linkedin": "https://www.linkedin.com/jobs/view/4100000001/",
    "naukri": "https://www.naukri.com/job-listings-python-developer-litware-infotech-bengaluru-2-to-5-years-291226000001",
}


def open_on_platform_host(page, platform: str, entry: str = "index.html"):
    from urllib.parse import urlparse
    from conftest import FORMS
    url = HOSTED[platform]
    host = urlparse(url).hostname

    def handler(route):
        path = urlparse(route.request.url).path
        base = path.rstrip("/").rsplit("/", 1)[-1]
        if "/_shared/" in path:
            f = FORMS / "_shared" / base
        elif base and (FORMS / platform / base).is_file():
            f = FORMS / platform / base
        else:
            f = FORMS / platform / entry
        if not f.is_file():
            return route.fulfill(status=404, body="not found")
        ctype = {"html": "text/html", "js": "application/javascript", "css": "text/css"}.get(f.suffix.lstrip("."), "application/octet-stream")
        route.fulfill(status=200, path=str(f), headers={"content-type": ctype + "; charset=utf-8"})

    page.route(lambda u: urlparse(u).hostname == host, handler)
    page.goto(url)
    page.wait_for_load_state("load")
    return page
