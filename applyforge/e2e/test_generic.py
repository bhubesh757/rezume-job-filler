"""Company career site built with real React 19 (Adventure Works Studio). Checks React state, not just the DOM."""
import json

import pytest

from helpers import (analyze, assert_left_empty_and_flagged, detect, fill_mappings, fill_profile, find_field,
                     manual_mapping, open_form, validate)

pytestmark = pytest.mark.usefixtures("engine_path")
APPLY = "generic/apply.html"


def _state(page):
    return json.loads(page.inner_text("#state-preview"))


def _open(page, base_url, q=""):
    return open_form(page, base_url, APPLY + q, wait_for="#careers-application")


def test_generic_detect(page, base_url):
    open_form(page, base_url, "generic/index.html")
    d = detect(page)
    assert d["platform"] == "generic"
    assert d["isJobPage"] is True
    assert d["job"]["title"] == "Frontend Engineer"
    assert "Adventure Works Studio" in d["job"]["company"]
    _open(page, base_url)
    d = detect(page)
    assert d["platform"] == "generic" and d["isApplicationForm"] is True


def test_generic_analyze_types(page, base_url):
    _open(page, base_url)
    fields = analyze(page)
    assert find_field(fields, r"current location")["html_type"] == "combobox"
    reloc = find_field(fields, r"relocate")
    assert reloc["html_type"] == "radio" and set(reloc["options"]) >= {"Yes", "No"}
    skills = find_field(fields, r"use regularly|skills")
    assert skills["html_type"] == "checkbox" and "Kubernetes" in skills["options"]
    assert find_field(fields, r"start date")["html_type"] == "date"
    assert find_field(fields, r"why do you want")["maxlength"] == 300
    assert find_field(fields, r"^email")["required"] is True


def test_generic_fill_reaches_react_state(page, base_url, profile, resume):
    _open(page, base_url)
    fill_profile(page, profile, resume)
    s = _state(page)
    for k, v in {"firstName": "Asha", "lastName": "Synthetic", "email": "asha.synthetic@example.com"}.items():
        assert page.input_value(f"#{k}") == v
        assert s[k] == v, f"React state for {k} is {s[k]!r}; DOM-only fill (value tracker not updated)"
    assert s["phone"] and s["phone"] == page.input_value("#phone")
    assert s["resume"] == "resume.pdf"


def test_generic_aria_combobox_autocomplete(page, base_url, profile):
    _open(page, base_url)
    fill_profile(page, profile)
    assert _state(page)["location"] == "Bengaluru, Karnataka, India", "combobox option was not picked"
    assert page.locator("#location-error").count() == 0


def test_generic_radio_and_checkbox_group(page, base_url, profile):
    _open(page, base_url)
    fill_profile(page, profile)
    s = _state(page)
    assert s["relocate"] == "Yes"
    assert {"Python", "React", "Kubernetes"} <= set(s["skills"]), s["skills"]
    assert not ({"Go", "Java", "TypeScript"} & set(s["skills"])), "checked skills the profile does not have"


def test_generic_date_field(page, base_url):
    _open(page, base_url)
    f = find_field(analyze(page), r"start date")
    fill_mappings(page, [manual_mapping(f, "date_available", "2027-02-01")])
    assert page.input_value("#startDate") == "2027-02-01"
    assert _state(page)["startDate"] == "2027-02-01"


def test_generic_textarea_respects_maxlength_and_counter(page, base_url):
    _open(page, base_url)
    f = find_field(analyze(page), r"why do you want")
    long = ("I like building tools for game artists. " * 10)[:350]
    res = fill_mappings(page, [manual_mapping(f, "why_company", long)])
    s = _state(page)
    dom = page.input_value("#whyUs")
    if f["field_id"] in res.get("filled", []):
        assert len(dom) <= 300 and dom == s["whyUs"]
        assert page.inner_text("#whyUs-counter") == f"{len(s['whyUs'])}/300"
    else:
        assert any(x.get("field_id") == f["field_id"] for x in res.get("skipped", [])), res


def test_generic_invalid_email_inline_error(page, base_url):
    _open(page, base_url)
    f = find_field(analyze(page), r"^email")
    fill_mappings(page, [manual_mapping(f, "email", "asha-at-example")])
    assert _state(page)["email"] == "asha-at-example"
    page.wait_for_selector("#email-error")
    assert "valid email" in page.inner_text("#email-error")
    v = validate(page)
    assert v["ok"] is False and any(i.get("field_id") == f["field_id"] for i in v["issues"]), v


def test_generic_consent_checkbox_not_ticked(page, base_url, profile, resume):
    _open(page, base_url)
    out = fill_profile(page, profile, resume)
    f = find_field(out["fields"], r"privacy notice|consent")
    assert_left_empty_and_flagged(out, f, page.is_checked("#consent"))
    assert _state(page)["consent"] is False


def test_generic_client_side_required_validation(page, base_url):
    _open(page, base_url)
    page.click("#submit-application")
    assert page.locator("#form-error-summary").is_visible()
    v = validate(page)
    assert v["ok"] is False and len(v["issues"]) >= 3
