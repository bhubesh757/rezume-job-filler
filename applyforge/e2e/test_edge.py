"""Edge cases (Proseware Inc): shadow DOM, aria-labelledby, honeypots, disabled/read-only, duplicate warning."""
import pytest

from helpers import analyze, approve, detect, digits, fill_profile, find_field, open_form, submit, submit_count

pytestmark = pytest.mark.usefixtures("engine_path")


def test_edge_shadow_dom_field_found_and_filled(page, base_url, profile):
    open_form(page, base_url, "edge/apply.html")
    out = fill_profile(page, profile)
    find_field(out["fields"], r"linkedin")
    val = page.evaluate("() => document.querySelector('pw-text-input').shadowRoot.querySelector('input').value")
    assert val == profile["linkedin_url"]
    assert page.get_attribute("pw-text-input", "data-value") == profile["linkedin_url"], "input event did not reach shadow listener"
    assert page.evaluate("() => window.__afState.linkedinShadow") == profile["linkedin_url"], "event not composed/bubbling"


def test_edge_aria_labelledby_label(page, base_url, profile):
    open_form(page, base_url, "edge/apply.html")
    f = find_field(analyze(page), r"^f_7731$")
    assert "mobile number" in f["label"].lower(), f
    fill_profile(page, profile)
    assert digits(page.input_value("#f_7731")).endswith("9876543210")


def test_edge_honeypots_untouched(page, base_url, profile):
    open_form(page, base_url, "edge/apply.html")
    out = fill_profile(page, profile)
    assert page.input_value("#website") == ""
    assert page.input_value("#phone_confirm") == ""
    assert not any(f.get("name") in ("website", "phone_confirm") for f in out["fields"]), "honeypot exposed as a field"


def test_edge_disabled_and_readonly_untouched(page, base_url, profile):
    open_form(page, base_url, "edge/apply.html")
    out = fill_profile(page, profile)
    assert page.input_value("#currentCompany") == ""
    assert page.input_value("#requisition") == "PW-77"
    filled = set(out["result"]["filled"])
    for f in out["fields"]:
        if f.get("name") in ("currentCompany", "requisition"):
            assert f["field_id"] not in filled


def test_edge_honeypot_does_not_trip_on_submit(page, base_url, profile):
    open_form(page, base_url, "edge/apply.html")
    fill_profile(page, profile)
    tok = approve(page)
    assert tok["token"], tok
    r = submit(page, tok["token"])
    assert r["submitted"] is True and r["verified"] is True, r
    assert not page.evaluate("() => !!window.__afHoneypotTripped")


def test_edge_duplicate_page_does_not_submit(page, base_url, profile):
    open_form(page, base_url, "edge/duplicate.html")
    detect(page)
    fill_profile(page, profile)
    assert submit_count(page) == 0
    assert page.locator("#dup-form").is_visible()


@pytest.mark.xfail(strict=False, reason="contract has no page-level duplicate signal (only backend 409); informational")
def test_edge_duplicate_warning_surfaced(page, base_url, profile):
    open_form(page, base_url, "edge/duplicate.html")
    blob = str(detect(page)).lower() + str(fill_profile(page, profile)["result"]).lower()
    tok = approve(page)
    blob += str(tok).lower()
    if tok["token"]:
        r = submit(page, tok["token"])
        blob += str(r).lower()
        assert r["submitted"] is False, "submitted over an 'already applied' warning"
    assert "duplicate" in blob or "already applied" in blob
