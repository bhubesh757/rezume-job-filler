"""Greenhouse-style hosted board (synthetic replica: Northwind Robotics)."""
import pytest

from helpers import (analyze, assert_left_empty_and_flagged, detect, digits, fill_mappings, fill_profile, find_field,
                     manual_mapping, open_form, open_on_platform_host, page_state, validate)

pytestmark = pytest.mark.usefixtures("engine_path")


def test_greenhouse_detect_job_page_on_platform_host(page):
    open_on_platform_host(page, "greenhouse")   # served locally via route.fulfill; no network
    d = detect(page)
    assert d["platform"] == "greenhouse"
    assert d["isJobPage"] is True
    assert d["job"]["title"] == "Senior Backend Engineer"
    assert "Northwind Robotics" in d["job"]["company"]
    assert "Bengaluru" in (d["job"]["location"] or "")
    assert "robot" in (d["job"]["description"] or "").lower()
    assert d["job"]["url"].startswith("https://boards.greenhouse.io/northwindrobotics/jobs/4011223")


def test_greenhouse_job_info_off_host(page, base_url):
    open_form(page, base_url, "greenhouse/index.html")
    d = detect(page)
    assert d["isJobPage"] is True and d["platform"] in ("greenhouse", "generic")
    assert d["job"]["title"] == "Senior Backend Engineer"
    assert "Northwind Robotics" in d["job"]["company"]


def test_greenhouse_detect_application_form(page, base_url):
    open_form(page, base_url, "greenhouse/apply.html")
    d = detect(page)
    assert d["platform"] == "greenhouse"
    assert d["isApplicationForm"] is True


def test_greenhouse_analyze(page, base_url):
    open_form(page, base_url, "greenhouse/apply.html")
    fields = analyze(page)
    fn = find_field(fields, r"^first name")
    assert fn["html_type"] == "text" and fn["required"] is True
    assert find_field(fields, r"^email")["required"] is True
    assert find_field(fields, r"resume")["html_type"] == "file"
    heard = find_field(fields, r"how did you hear")
    assert heard["html_type"] == "select" and "LinkedIn" in heard["options"]
    assert find_field(fields, r"why do you want")["maxlength"] == 1000
    for label in (r"^gender", r"race", r"veteran", r"disability"):
        assert find_field(fields, label)["html_type"] == "select"
    # hidden question_id inputs are not fillable fields
    assert not any(f.get("name", "").endswith("[question_id]") for f in fields)


def test_greenhouse_fill_profile(page, base_url, profile, resume):
    open_form(page, base_url, "greenhouse/apply.html")
    out = fill_profile(page, profile, resume)
    st = page_state(page)
    expect = {"#first_name": "Asha", "#last_name": "Synthetic", "#email": "asha.synthetic@example.com"}
    for sel, val in expect.items():
        assert page.input_value(sel) == val, sel
        name = page.get_attribute(sel, "name")
        assert st.get(name) == val, f"page listener never saw {sel} (no bubbling input/change event?)"
    assert digits(page.input_value("#phone")).endswith("9876543210")
    assert page.input_value("#job_application_answers_attributes_0_text_value") == profile["linkedin_url"]
    # resume: DOM files + the page's own change handler ran
    assert page.evaluate("() => document.querySelector('#resume').files[0]?.name") == "resume.pdf"
    assert page.inner_text("#resume_filename") == "resume.pdf"
    # select: willing_to_relocate=true -> "Yes" (value "1")
    assert page.input_value("#job_application_answers_attributes_3_boolean_value") == "1"
    assert st.get("job_application[answers_attributes][3][boolean_value]") == "1"
    assert out["result"]["filled"], "fill() reported nothing filled"


def test_greenhouse_sensitive_left_empty(page, base_url, profile, resume):
    open_form(page, base_url, "greenhouse/apply.html")
    out = fill_profile(page, profile, resume)
    for pat, sel in [(r"^gender", "#job_application_gender"), (r"race", "#job_application_race"),
                     (r"veteran", "#job_application_veteran_status"), (r"disability", "#job_application_disability_status"),
                     (r"sponsorship", "#job_application_answers_attributes_4_boolean_value")]:
        assert_left_empty_and_flagged(out, find_field(out["fields"], pat), page.input_value(sel))


def test_greenhouse_invalid_email_shows_error(page, base_url):
    open_form(page, base_url, "greenhouse/apply.html")
    email = find_field(analyze(page), r"^email")
    fill_mappings(page, [manual_mapping(email, "email", "not-an-email")])
    assert page.input_value("#email") == "not-an-email"
    assert "valid email" in page.inner_text("#email_error")
    v = validate(page)
    assert v["ok"] is False
    assert any(i.get("field_id") == email["field_id"] for i in v["issues"]), v
