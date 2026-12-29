"""Sanity checks on the synthetic forms themselves (no engine needed).

If these fail, the test bed is broken, not the extension."""
import json

import pytest

from conftest import FORMS
from helpers import open_form, submit_count

PAGES = sorted(str(p.relative_to(FORMS)) for p in FORMS.glob("*/*.html") if p.parent.name not in ("react-src", "node_modules"))
APPLY_PAGES = {
    "greenhouse": ("greenhouse/apply.html", None),
    "lever": ("lever/apply.html", None),
    "workday": ("workday/apply.html", None),
    "icims": ("icims/apply.html", "icims_content_iframe"),
    "linkedin": ("linkedin/apply.html", None),
    "naukri": ("naukri/apply.html", None),
    "generic": ("generic/apply.html", None),
    "edge": ("edge/apply.html", None),
}


@pytest.mark.parametrize("path", PAGES, ids=[p.replace("/", "-").replace(".html", "") for p in PAGES])
def test_every_page_shows_synthetic_banner(page, base_url, path):
    open_form(page, base_url, path)
    banner = page.locator(".synthetic-banner").first
    assert banner.is_visible()
    assert banner.inner_text().strip() == "Synthetic test form - not a real company"
    assert page.af_errors == [], page.af_errors


@pytest.mark.parametrize("platform", list(APPLY_PAGES), ids=list(APPLY_PAGES))
def test_captcha_variant_renders_placeholder(page, base_url, platform):
    path, frame = APPLY_PAGES[platform]
    open_form(page, base_url, path + "?captcha=1")
    target = page
    if frame:
        page.wait_for_selector(f"#{frame}")
        target = page.frame(name=frame)
        target.wait_for_load_state("load")
    target.wait_for_selector(".g-recaptcha", state="attached")
    assert target.locator(".g-recaptcha").count() == 1
    # And no placeholder without the flag
    open_form(page, base_url, path)
    target = page.frame(name=frame) if frame else page
    if frame:
        target.wait_for_load_state("load")
    assert target.locator(".g-recaptcha").count() == 0


def test_greenhouse_mock_submit_by_hand(page, base_url, tmp_path):
    """A human-style fill + click proves the mock submit and confirmation work."""
    open_form(page, base_url, "greenhouse/apply.html")
    page.fill("#first_name", "Test"); page.fill("#last_name", "Person"); page.fill("#email", "t.person@example.com")
    f = tmp_path / "cv.pdf"; f.write_bytes(b"%PDF-1.4\n%%EOF\n")
    page.set_input_files("#resume", str(f))
    page.select_option("#job_application_answers_attributes_2_answer_selected_options_attributes_0_question_option_id", label="Other")
    page.select_option("#job_application_answers_attributes_3_boolean_value", label="No")
    page.select_option("#job_application_answers_attributes_4_boolean_value", label="No")
    page.click("#submit_app")
    page.wait_for_selector("#af-confirmation")
    assert "Thank you for applying" in page.inner_text("#af-confirmation")
    assert submit_count(page) == 1


def test_greenhouse_captcha_blocks_manual_submit(page, base_url, tmp_path):
    open_form(page, base_url, "greenhouse/apply.html?captcha=1")
    page.click("#submit_app")
    assert "CAPTCHA" in page.inner_text(".af-submit-error")
    assert submit_count(page) == 0


def test_generic_react_value_tracker_is_real(page, base_url):
    """Negative control: assigning .value without the native setter + input event must NOT reach React state."""
    open_form(page, base_url, "generic/apply.html", wait_for="#careers-application")
    page.evaluate("""() => { const el = document.querySelector('#firstName'); el.value = 'Ghost';
                              el.dispatchEvent(new Event('input', {bubbles: true})); }""")
    state = json.loads(page.inner_text("#state-preview"))
    assert state["firstName"] == "", "React saw a plain .value assignment; the tracker is not behaving like production React"
    page.fill("#firstName", "Real")
    assert json.loads(page.inner_text("#state-preview"))["firstName"] == "Real"


def test_workday_wizard_blocks_on_required(page, base_url):
    open_form(page, base_url, "workday/apply.html")
    page.click("[data-automation-id=bottom-navigation-next-button]")
    assert page.locator("[data-automation-id=errorBanner]").is_visible()
    assert page.evaluate("() => window.__wdStep()") == 1


def test_naukri_location_requires_pick(page, base_url):
    open_form(page, base_url, "naukri/apply.html")
    page.fill("#locationSugg", "Beng")
    page.click("#sugDrp_locationSugg li:first-child")
    assert page.input_value("#currentLocationId") == "97"
    page.fill("#keySkillsInput", "Python"); page.press("#keySkillsInput", "Enter")
    assert page.evaluate("() => window.__afState.keySkills") == ["Python"]


from helpers import HOSTED, open_on_platform_host  # noqa: E402


@pytest.mark.parametrize("platform", list(HOSTED), ids=list(HOSTED))
def test_platform_host_mode_serves_local_replica(page, platform):
    """Host mode answers from local files only; the banner proves it is the replica, not the real site."""
    seen = []
    page.on("request", lambda r: seen.append(r.url))
    open_on_platform_host(page, platform)
    assert page.locator(".synthetic-banner").first.is_visible()
    assert page.af_errors == [], page.af_errors
    assert all(u.startswith(HOSTED[platform].split("/", 3)[0] + "//" + HOSTED[platform].split("/")[2]) for u in seen), seen
