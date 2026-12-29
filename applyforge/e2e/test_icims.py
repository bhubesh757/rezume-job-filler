"""iCIMS-style portal (synthetic replica: Tailspin Logistics). The form lives in a same-origin iframe."""
import pytest

from helpers import assert_left_empty_and_flagged, detect, digits, fill_profile, find_field, open_form, open_on_platform_host, page_state

pytestmark = pytest.mark.usefixtures("engine_path")
FRAME = "icims_content_iframe"


def _frame(page):
    page.wait_for_selector(f"#{FRAME}")
    f = page.frame(name=FRAME)
    f.wait_for_load_state("load")
    f.wait_for_selector("form, .iCIMS_JobContainer")
    return f


def test_icims_detect_parent_and_job_frame(page, base_url):
    open_form(page, base_url, "icims/index.html")
    assert detect(page)["platform"] == "icims"
    open_on_platform_host(page, "icims")
    assert detect(page)["platform"] == "icims"
    d = detect(_frame(page))
    assert d["platform"] == "icims"
    assert d["isJobPage"] is True
    assert d["job"]["title"] == "Logistics Data Analyst"
    assert "Tailspin Logistics" in d["job"]["company"]


def test_icims_detect_form_in_iframe(page, base_url):
    open_form(page, base_url, "icims/apply.html")
    d = detect(_frame(page))
    assert d["platform"] == "icims" and d["isApplicationForm"] is True


def test_icims_fill_in_iframe(page, base_url, profile, resume):
    open_form(page, base_url, "icims/apply.html")
    fr = _frame(page)
    out = fill_profile(fr, profile, resume)
    st = page_state(fr)

    def val(i):
        return fr.input_value(f'[id="{i}"]')
    assert val("PersonProfileFields.FirstName") == "Asha"
    assert val("PersonProfileFields.LastName") == "Synthetic"
    assert val("PersonProfileFields.Email") == "asha.synthetic@example.com"
    assert st.get("PersonProfileFields.Email") == "asha.synthetic@example.com"
    assert digits(val("PersonProfileFields.PhoneNumber")).endswith("9876543210")
    assert val("PersonProfileFields.AddressCity") == "Bengaluru"
    assert val("PersonProfileFields.AddressCountry") == "IN"
    assert val("PersonProfileFields.CurrentEmployer") == "Example Systems Pvt Ltd"
    assert fr.inner_text("#resume_name") == "resume.pdf"
    assert_left_empty_and_flagged(out, find_field(out["fields"], r"18 years"), val("Question_Age18"))
