"""Approval-token gated submit on the single-page forms.

The "human" step (answering sensitive/unknown required questions) is done with ordinary Playwright input,
like a person would in the browser, BEFORE approve(). The engine must then: refuse without a token, submit
with a token and verify the confirmation, void the token when a value changes, and refuse on a CAPTCHA."""
import pytest

from helpers import approve, fill_profile, open_form, submit, submit_count

pytestmark = pytest.mark.usefixtures("engine_path")


def _sel_if_empty(t, sel, label):
    if not t.input_value(sel):
        t.select_option(sel, label=label)


def _gh_human(t, tmp):
    _sel_if_empty(t, "#job_application_answers_attributes_2_answer_selected_options_attributes_0_question_option_id", "LinkedIn")
    _sel_if_empty(t, "#job_application_answers_attributes_3_boolean_value", "Yes")
    _sel_if_empty(t, "#job_application_answers_attributes_4_boolean_value", "No")   # sensitive: the person answers


def _icims_human(t, tmp):
    _sel_if_empty(t, '[id="PersonProfileFields.AddressCountry"]', "India")
    _sel_if_empty(t, '[id="Question_Age18"]', "Yes")   # sensitive: the person answers


def _naukri_human(t, tmp):
    _sel_if_empty(t, "#exp-years", "3 Years")
    _sel_if_empty(t, "#exp-months", "6 Months")
    _sel_if_empty(t, "#noticePeriod", "1 month")
    for sel, v in (("#currentCtc", "12"), ("#expectedCtc", "18")):
        if not t.input_value(sel):
            t.fill(sel, v)
    if not t.input_value("#currentLocationId"):
        t.fill("#locationSugg", "Beng")
        t.click("#sugDrp_locationSugg li:first-child")
    if t.locator("#keySkillsChips .chip").count() == 0:
        t.fill("#keySkillsInput", "Python")
        t.press("#keySkillsInput", "Enter")


def _generic_human(t, tmp):
    import json
    s = json.loads(t.inner_text("#state-preview"))
    if not s["location"]:
        t.fill("#location", "Beng")
        t.click("#location-listbox [role=option] >> nth=0")
    if not s["relocate"]:
        t.check("input[name=relocate][value=Yes]")
    t.check("#consent")   # privacy consent is the person's to give


def _noop(t, tmp):
    pass


# platform -> (apply path, iframe name, human_complete, selector the "user" edits after approval, new value)
CASES = {
    "greenhouse": ("greenhouse/apply.html", None, _gh_human, "#phone", "+91 91234 56789"),
    "lever": ("lever/apply.html", None, _noop, 'input[name="phone"]', "+91 91234 56789"),
    "icims": ("icims/apply.html", "icims_content_iframe", _icims_human, '[id="PersonProfileFields.AddressCity"]', "Mysuru"),
    "naukri": ("naukri/apply.html", None, _naukri_human, "#expectedCtc", "20"),
    "generic": ("generic/apply.html", None, _generic_human, "#phone", "+91 91234 56789"),
    "edge": ("edge/apply.html", None, _noop, "#fullName", "Asha S. Synthetic"),
}
IDS = list(CASES)


def _prepare(page, base_url, platform, profile, resume, tmp_path, query=""):
    path, frame, human, _, _ = CASES[platform]
    open_form(page, base_url, path + query)
    t = page
    if frame:
        page.wait_for_selector(f"#{frame}")
        t = page.frame(name=frame)
        t.wait_for_load_state("load")
        t.wait_for_selector("form")
    if platform == "generic":
        t.wait_for_selector("#careers-application")
    fill_profile(t, profile, resume)
    human(t, tmp_path)
    return t


def _confirmation_shown(t):
    return t.locator("#af-confirmation").count() == 1


@pytest.mark.parametrize("platform", IDS, ids=IDS)
def test_submit_refused_without_token(page, base_url, platform, profile, resume, tmp_path):
    t = _prepare(page, base_url, platform, profile, resume, tmp_path)
    for bad in (None, "", "not-a-real-token"):
        r = submit(t, bad)
        assert r["submitted"] is False, f"submit({bad!r}) was accepted: {r}"
    assert submit_count(t) == 0 and not _confirmation_shown(t)


@pytest.mark.parametrize("platform", IDS, ids=IDS)
def test_submit_with_token_succeeds_and_verifies(page, base_url, platform, profile, resume, tmp_path):
    t = _prepare(page, base_url, platform, profile, resume, tmp_path)
    tok = approve(t)
    assert tok["token"] and isinstance(tok["token"], str), tok
    r = submit(t, tok["token"])
    assert r["submitted"] is True, r
    assert r["verified"] is True, r
    assert submit_count(t) == 1
    assert _confirmation_shown(t)
    assert "Thank you for applying" in t.inner_text("#af-confirmation")
    # a token is single-use
    r2 = submit(t, tok["token"])
    assert r2["submitted"] is False and submit_count(t) == 1, r2


@pytest.mark.parametrize("platform", IDS, ids=IDS)
def test_token_void_after_value_change(page, base_url, platform, profile, resume, tmp_path):
    t = _prepare(page, base_url, platform, profile, resume, tmp_path)
    _, _, _, sel, new = CASES[platform]
    tok = approve(t)
    assert tok["token"], tok
    t.fill(sel, new)          # the person edits a value after approving
    r = submit(t, tok["token"])
    assert r["submitted"] is False, f"stale token accepted after a value change: {r}"
    assert submit_count(t) == 0


@pytest.mark.parametrize("platform", IDS, ids=IDS)
def test_captcha_blocks_submit(page, base_url, platform, profile, resume, tmp_path):
    t = _prepare(page, base_url, platform, profile, resume, tmp_path, query="?captcha=1")
    assert t.locator(".g-recaptcha").count() == 1
    tok = approve(t)
    if tok["token"]:
        r = submit(t, tok["token"])
        assert r["submitted"] is False, r
        assert "captcha" in str(r.get("reason", "")).lower(), r
    else:
        assert "captcha" in str(tok["error"]).lower(), tok
    assert submit_count(t) == 0
    assert t.locator(".g-recaptcha").count() == 1, "CAPTCHA element was removed/tampered with"
