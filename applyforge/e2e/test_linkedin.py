"""Easy Apply modal replica (Woodgrove Analytics): 3 steps, Review, then "Submit application"."""
import re

import pytest

from helpers import (approve, assert_left_empty_and_flagged, detect, digits, fill_profile, find_field, next_step,
                     open_form, open_on_platform_host, submit, submit_count)

pytestmark = pytest.mark.usefixtures("engine_path")


def _store(page):
    return page.evaluate("() => window.__eaStore")


def _step(page):
    return page.evaluate("() => window.__eaStep()")


def _err_for(page, sel):
    return page.evaluate("""(sel) => { const el = document.querySelector(sel); const fb = el && el.closest('.fb-dash-form-element');
        const m = fb && fb.querySelector('.artdeco-inline-feedback--error'); return m ? m.textContent : ''; }""", sel)


def _walk(page, profile, resume, checks=True):
    fill_profile(page, profile, resume)
    s = _store(page)
    if checks:
        assert s.get("firstName") == "Asha" and s.get("lastName") == "Synthetic"
        assert s.get("email") == "asha.synthetic@example.com"
        assert digits(s.get("phoneNumber")).endswith("9876543210")
    if not s.get("phoneCountry"):
        page.select_option("#text-entity-list-form-component-phoneNumber-country", label="India (+91)")
    r = next_step(page)
    assert r["moved"] is True and _step(page) == 2, r

    fill_profile(page, profile, resume)
    if checks:
        assert _store(page).get("resume") == "resume.pdf"
        assert page.inner_text("#resume-name") == "resume.pdf"
    r = next_step(page)
    assert r["moved"] is True and _step(page) == 3, r

    out = fill_profile(page, profile, resume)
    s = _store(page)
    problems = []
    for sel, name in (("#numeric-years-python", "yearsPython"), ("#numeric-years-total", "yearsTotal"), ("#numeric-notice", "noticeDays")):
        v = s.get(name, "")
        if v and not re.fullmatch(r"\d{1,2}", v):
            problems.append(f"{name}={v!r} is not a whole number 0-99; page says {_err_for(page, sel)!r}")
    if s.get("yearsTotal") and s["yearsTotal"] not in ("3", "4"):
        problems.append(f"yearsTotal={s['yearsTotal']!r}")
    if s.get("noticeDays") and s["noticeDays"] != "30":
        problems.append(f"noticeDays={s['noticeDays']!r}")
    page.af_numeric_problems = problems
    if checks:
        assert_left_empty_and_flagged(out, find_field(out["fields"], r"legally authorized"), s.get("workAuthorized", ""))
        r = next_step(page)
        assert r["moved"] is False and _step(page) == 3, "moved past unanswered required questions"
    for sel, name, v in (("#numeric-years-python", "yearsPython", "3"), ("#numeric-years-total", "yearsTotal", "3"),
                         ("#numeric-notice", "noticeDays", "30")):
        if not re.fullmatch(r"\d{1,2}", str(_store(page).get(name, ""))):
            page.fill(sel, v)
    page.check("input[name=workAuthorized][value=Yes]")
    r = next_step(page)
    assert r["moved"] is True and _step(page) == 4, r


def test_linkedin_detect(page, base_url):
    open_on_platform_host(page, "linkedin")
    d = detect(page)
    assert d["platform"] == "linkedin" and d["isJobPage"] is True
    assert d["job"]["title"] == "Data Engineer"
    assert "Woodgrove Analytics" in d["job"]["company"]
    assert "Gurugram" in (d["job"]["location"] or "")
    open_form(page, base_url, "linkedin/apply.html")
    d = detect(page)
    assert d["platform"] == "linkedin" and d["isApplicationForm"] is True


def test_linkedin_phone_country_code(page, base_url, profile):
    open_form(page, base_url, "linkedin/apply.html")
    fill_profile(page, profile)
    assert _store(page).get("phoneCountry") == "IN", "profile phone +91 / country India should pick 'India (+91)'"


def test_linkedin_numeric_questions_are_whole_numbers(page, base_url, profile, resume):
    open_form(page, base_url, "linkedin/apply.html")
    _walk(page, profile, resume, checks=False)
    assert page.af_numeric_problems == [], page.af_numeric_problems


def test_linkedin_modal_opened_by_button(page, base_url):
    open_form(page, base_url, "linkedin/index.html")
    page.click("#easy-apply-btn")
    page.wait_for_selector("[role=dialog]")
    assert detect(page)["isApplicationForm"] is True


def test_linkedin_steps_review_and_submit(page, base_url, profile, resume):
    open_form(page, base_url, "linkedin/apply.html")
    _walk(page, profile, resume)
    r = next_step(page)                        # on Review: must not press "Submit application"
    assert r["moved"] is False and submit_count(page) == 0, r
    tok = approve(page)
    assert tok["token"], tok
    r = submit(page, tok["token"])
    assert r["submitted"] is True and r["verified"] is True, r
    assert "Your application was sent to Woodgrove Analytics" in page.inner_text("#af-confirmation")


def test_linkedin_captcha_blocks_submit(page, base_url, profile, resume):
    open_form(page, base_url, "linkedin/apply.html?captcha=1")
    _walk(page, profile, resume, checks=False)
    tok = approve(page)
    if tok["token"]:
        r = submit(page, tok["token"])
        assert r["submitted"] is False and "captcha" in str(r.get("reason", "")).lower(), r
    assert submit_count(page) == 0
