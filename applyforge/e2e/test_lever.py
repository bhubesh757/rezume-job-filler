"""Lever-style hosted posting (synthetic replica: Fabrikam Labs)."""
import pytest

from helpers import analyze, detect, digits, fill_profile, find_field, mapping_for, open_form, open_on_platform_host, page_state

pytestmark = pytest.mark.usefixtures("engine_path")


def test_lever_detect_job_page_on_platform_host(page):
    open_on_platform_host(page, "lever")
    d = detect(page)
    assert d["platform"] == "lever"
    assert d["isJobPage"] is True
    assert d["job"]["title"] == "Platform Engineer"
    assert "Fabrikam Labs" in d["job"]["company"]
    assert "Pune" in (d["job"]["location"] or "")


def test_lever_detect_application_form(page, base_url):
    open_form(page, base_url, "lever/apply.html")
    d = detect(page)
    assert d["platform"] == "lever" and d["isApplicationForm"] is True


def test_lever_analyze(page, base_url):
    open_form(page, base_url, "lever/apply.html")
    fields = analyze(page)
    name = find_field(fields, r"^full name")
    assert name["name"] == "name" and name["required"] is True
    assert find_field(fields, r"^urls\[LinkedIn\]$|linkedin url")["html_type"] in ("text", "url")
    assert find_field(fields, r"^urls\[GitHub\]$|github url")
    assert find_field(fields, r"resume")["html_type"] == "file"
    assert find_field(fields, r"comments|additional information")["html_type"] == "textarea"


def test_lever_fill_profile(page, base_url, profile, resume):
    open_form(page, base_url, "lever/apply.html")
    out = fill_profile(page, profile, resume)
    st = page_state(page)
    checks = {"name": "Asha Synthetic", "email": "asha.synthetic@example.com", "org": "Example Systems Pvt Ltd",
              "urls[LinkedIn]": profile["linkedin_url"], "urls[GitHub]": profile["github_url"],
              "urls[Portfolio]": profile["portfolio_url"]}
    for n, val in checks.items():
        assert page.input_value(f'input[name="{n}"]') == val, n
        assert st.get(n) == val, f"page listener never saw {n}"
    assert digits(page.input_value('input[name="phone"]')).endswith("9876543210")
    assert "Bengaluru" in page.input_value('input[name="location"]')
    assert page.inner_text("#resume-upload-filename") == "resume.pdf"
    # free-text "additional information": rules-only mapper must not present a guess as certain
    m = mapping_for(out, find_field(out["fields"], r"comments|additional information"))
    if m and m.get("value"):
        assert m["needs_review"] is True, m
