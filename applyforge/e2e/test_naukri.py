"""Indian job portal replica (Litware Infotech): CTC in LPA, notice period, location suggestor, skill chips."""
import pytest

from helpers import analyze, detect, digits, fill_profile, find_field, open_form, open_on_platform_host, page_state

pytestmark = pytest.mark.usefixtures("engine_path")


def test_naukri_detect(page, base_url):
    open_on_platform_host(page, "naukri")
    d = detect(page)
    assert d["platform"] == "naukri"
    assert d["isJobPage"] is True
    assert d["job"]["title"] == "Python Developer"
    assert "Litware Infotech" in d["job"]["company"]
    open_form(page, base_url, "naukri/apply.html")
    d = detect(page)
    assert d["platform"] == "naukri" and d["isApplicationForm"] is True


def test_naukri_analyze(page, base_url):
    open_form(page, base_url, "naukri/apply.html")
    fields = analyze(page)
    np_ = find_field(fields, r"notice period")
    assert np_["html_type"] == "select"
    assert {"15 days or less", "1 month", "2 months", "3 months"} <= set(np_["options"])
    assert find_field(fields, r"current ctc")
    assert find_field(fields, r"expected ctc")
    assert find_field(fields, r"current location")["html_type"] in ("combobox", "text")
    assert find_field(fields, r"key skills")


def test_naukri_fill_profile(page, base_url, profile, resume):
    open_form(page, base_url, "naukri/apply.html")
    fill_profile(page, profile, resume)
    st = page_state(page)
    assert page.input_value("#name") == "Asha Synthetic"
    assert page.input_value("#email") == "asha.synthetic@example.com"
    assert digits(page.input_value("#mobile")).endswith("9876543210")
    assert page.inner_text("#mobile-err") == "", "mobile number format rejected by the page"
    assert float(page.input_value("#currentCtc")) == 12.0
    assert float(page.input_value("#expectedCtc")) == 18.0
    assert page.inner_text("#cctc-err") == "" and page.inner_text("#ectc-err") == ""
    assert page.input_value("#noticePeriod") == "30", "notice_period_days=30 should pick '1 month'"
    assert st.get("noticePeriod") == "30"


def test_naukri_experience_years_and_months(page, base_url, profile):
    open_form(page, base_url, "naukri/apply.html")
    fill_profile(page, profile)
    assert page.input_value("#exp-years") == "3", "3.5 years -> 3 Years"
    assert page.input_value("#exp-months") == "6", "3.5 years -> 6 Months"


def test_naukri_location_autocomplete_picks_suggestion(page, base_url, profile):
    open_form(page, base_url, "naukri/apply.html")
    fill_profile(page, profile)
    assert page.input_value("#currentLocationId") == "97", (
        "current location must be chosen from the suggestion list (typed text alone is rejected by the site); "
        f"input shows {page.input_value('#locationSugg')!r}")
    assert page.input_value("#locationSugg").startswith("Bengaluru")


def test_naukri_key_skills_chips(page, base_url, profile):
    open_form(page, base_url, "naukri/apply.html")
    out = fill_profile(page, profile)
    chips = page.eval_on_selector_all("#keySkillsChips .chip", "els => els.map(e => e.dataset.skill)")
    assert {"Python", "FastAPI", "React", "Kubernetes"} <= set(chips), chips
    assert set(page_state(page).get("keySkills", [])) >= {"Python", "Kubernetes"}
    assert page.input_value("#keySkillsInput") == "", "chip input left with un-committed text"
    f = find_field(out["fields"], r"key skills")
    assert f["field_id"] in out["result"]["filled"], f"chips were created but fill() reported: {out['result']['skipped']}"
