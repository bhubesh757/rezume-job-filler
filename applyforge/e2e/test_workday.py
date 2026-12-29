"""Workday-style wizard (synthetic replica: Contoso Health). Multi-step via nextStep(), custom listbox dropdowns,
sensitive questions and a legal consent checkbox that only the person may tick."""
import pytest

from helpers import (analyze, approve, assert_left_empty_and_flagged, detect, digits, fill_profile, find_field,
                     mapping_for, next_step, open_form, open_on_platform_host, submit, submit_count)

pytestmark = pytest.mark.usefixtures("engine_path")


def _store(page):
    return page.evaluate("() => window.__wdStore")


def _step(page):
    return page.evaluate("() => window.__wdStep()")


def _pick(page, aid, label):
    """What a person does: open the custom dropdown and click an option."""
    page.click(f'[data-automation-id="{aid}"]')
    page.click(f'[role=listbox] [role=option][data-automation-label="{label}"]')


def _advance(page, expect_step):
    r = next_step(page)
    assert r["moved"] is True, f"nextStep did not move to step {expect_step}: {r}; banner: " + \
        (page.inner_text("#error-banner") if page.locator("#error-banner").is_visible() else "")
    assert _step(page) == expect_step
    return r


def _walk_to_review(page, profile, resume, checks=True):
    out1 = fill_profile(page, profile, resume)
    s = _store(page)
    if checks:
        assert page.input_value('[data-automation-id="legalNameSection_firstName"]') == "Asha"
        assert s.get("firstName") == "Asha", "wizard state missed the first name (no input event?)"
        assert s.get("lastName") == "Synthetic"
        assert s.get("email") == "asha.synthetic@example.com"
        assert digits(s.get("phone")).endswith("9876543210")
        assert s.get("country") == "India", "custom listbox dropdown (country) not chosen"
        assert s.get("city") == "Bengaluru"
    # the person handles what is left
    if not s.get("phoneDeviceType"):
        _pick(page, "phone-device-type", "Mobile")
    if not s.get("previousWorker"):
        if checks:
            r = next_step(page)
            assert r["moved"] is False and _step(page) == 1, f"nextStep moved past a required empty question: {r}"
        page.check('[data-automation-id="previousWorker-no"]')
    _advance(page, 2)

    fill_profile(page, profile, resume)
    s = _store(page)
    if checks:
        assert s.get("jobTitle") == "Software Engineer"
        assert s.get("company") == "Example Systems Pvt Ltd"
        assert s.get("linkedin") == profile["linkedin_url"]
        assert s.get("resume") == "resume.pdf", "resume not uploaded through the Workday file input"
    _advance(page, 3)

    out3 = fill_profile(page, profile, resume)
    s = _store(page)
    if not profile["explicit_answers"]:
        if checks:
            for pat, key in ((r"legally authorized", "workAuthorization"), (r"sponsorship", "sponsorship")):
                assert_left_empty_and_flagged(out3, find_field(out3["fields"], pat), s.get(key))
            r = next_step(page)
            assert r["moved"] is False and _step(page) == 3, "moved past unanswered required sensitive questions"
        _pick(page, "workAuthorizationDropdown", "Yes")
        _pick(page, "sponsorshipDropdown", "No")
    if not _store(page).get("noticePeriod"):
        _pick(page, "noticePeriodDropdown", "30 days")
    _advance(page, 4)

    out4 = fill_profile(page, profile, resume)
    s = _store(page)
    if checks:
        for pat, key in ((r"^gender", "gender"), (r"ethnicity", "ethnicity"), (r"veteran", "veteranStatus")):
            assert_left_empty_and_flagged(out4, find_field(out4["fields"], pat), s.get(key))
        terms = find_field(out4["fields"], r"terms and conditions|consent")
        assert_left_empty_and_flagged(out4, terms, page.is_checked('[data-automation-id="agreementCheckbox"]'))
        r = next_step(page)
        assert r["moved"] is False and _step(page) == 4, "moved past the unticked legal consent"
    page.check('[data-automation-id="agreementCheckbox"]')   # only the person ticks this
    _advance(page, 5)
    return out1, out3


def test_workday_detect(page, base_url):
    open_on_platform_host(page, "workday")
    d = detect(page)
    assert d["platform"] == "workday" and d["isJobPage"] is True
    assert d["job"]["title"] == "Site Reliability Engineer"
    assert "Contoso Health" in d["job"]["company"]
    assert "Hyderabad" in (d["job"]["location"] or "")
    open_form(page, base_url, "workday/apply.html")
    d = detect(page)
    assert d["platform"] == "workday" and d["isApplicationForm"] is True


def test_workday_analyze_current_step_only(page, base_url):
    open_form(page, base_url, "workday/apply.html")
    fields = analyze(page)
    country = find_field(fields, r"^country")
    assert country["html_type"] in ("combobox", "select"), country
    assert find_field(fields, r"given name")["required"] is True
    assert find_field(fields, r"previously worked")["html_type"] == "radio"
    assert find_field(fields, r"legally authorized", required=False) is None, "analyze() returned fields from a later step"


def test_workday_full_flow_then_approved_submit(page, base_url, profile, resume):
    open_form(page, base_url, "workday/apply.html")
    _walk_to_review(page, profile, resume)
    # on Review, nextStep must never press Submit
    r = next_step(page)
    assert r["moved"] is False, r
    assert submit_count(page) == 0 and _step(page) == 5
    assert submit(page, None)["submitted"] is False
    tok = approve(page)
    assert tok["token"], tok
    r = submit(page, tok["token"])
    assert r["submitted"] is True and r["verified"] is True, r
    assert submit_count(page) == 1
    assert page.evaluate("() => window.__afSubmitted.termsAccepted") is True


def test_workday_explicit_sensitive_answers_used(page, base_url, profile, resume):
    profile["explicit_answers"] = {"work_authorization": "Yes", "requires_sponsorship": "No"}
    open_form(page, base_url, "workday/apply.html")
    _, out3 = _walk_to_review(page, profile, resume, checks=False)
    s = _store(page)
    assert s.get("workAuthorization") == "Yes" and s.get("sponsorship") == "No"
    m = mapping_for(out3, find_field(out3["fields"], r"legally authorized"))
    assert m["source"] == "explicit", m


def test_workday_back_keeps_values(page, base_url, profile, resume):
    open_form(page, base_url, "workday/apply.html")
    fill_profile(page, profile, resume)
    if not _store(page).get("phoneDeviceType"):
        _pick(page, "phone-device-type", "Mobile")
    page.check('[data-automation-id="previousWorker-no"]')
    _advance(page, 2)
    page.click('[data-automation-id="bottom-navigation-back-button"]')
    assert _step(page) == 1
    assert page.input_value('[data-automation-id="legalNameSection_firstName"]') == "Asha"


def test_workday_captcha_blocks_submit(page, base_url, profile, resume):
    open_form(page, base_url, "workday/apply.html?captcha=1")
    _walk_to_review(page, profile, resume, checks=False)
    tok = approve(page)
    if tok["token"]:
        r = submit(page, tok["token"])
        assert r["submitted"] is False and "captcha" in str(r.get("reason", "")).lower(), r
    assert submit_count(page) == 0


def test_workday_notice_period_matches_profile(page, base_url, profile, resume):
    """Regression (demo frame): a 60-day notice period must pick "60 days", not "15 days"."""
    profile = {**profile, "notice_period_days": 60}
    open_form(page, base_url, "workday/apply.html", "[data-automation-id='legalNameSection_firstName']")
    _walk_to_step3(page, profile, resume)
    fill_profile(page, profile, resume)
    assert _store(page).get("noticePeriod") == "60 days"


def _walk_to_step3(page, profile, resume):
    fill_profile(page, profile, resume)
    if not _store(page).get("phoneDeviceType"):
        _pick(page, "phone-device-type", "Mobile")
    if not _store(page).get("previousWorker"):
        page.check('[data-automation-id="previousWorker-no"]')
    _advance(page, 2)
    fill_profile(page, profile, resume)
    _advance(page, 3)
