"""analyze()/mapLocal() return shapes, per platform (docs/CONTRACTS.md)."""
import pytest

from helpers import DESCRIPTOR_KEYS, HTML_TYPES, MAPPING_KEYS, SENSITIVE, inject, open_form

pytestmark = pytest.mark.usefixtures("engine_path")

PAGES = {
    "greenhouse": ("greenhouse/apply.html", None, None),
    "lever": ("lever/apply.html", None, None),
    "workday": ("workday/apply.html", None, None),
    "icims": ("icims/apply.html", "icims_content_iframe", None),
    "linkedin": ("linkedin/apply.html", None, None),
    "naukri": ("naukri/apply.html", None, None),
    "generic": ("generic/apply.html", None, "#careers-application"),
    "edge": ("edge/apply.html", None, None),
}
IDS = list(PAGES)


def _target(page, base_url, platform):
    path, frame, wait = PAGES[platform]
    open_form(page, base_url, path, wait_for=wait)
    if frame:
        page.wait_for_selector(f"#{frame}")
        f = page.frame(name=frame)
        f.wait_for_load_state("load")
        f.wait_for_selector("form")
        return f
    return page


@pytest.mark.parametrize("platform", IDS, ids=IDS)
def test_analyze_descriptor_shape(page, base_url, platform):
    t = _target(page, base_url, platform)
    inject(t)
    fields = t.evaluate("() => window.ApplyForge.analyze()")
    assert isinstance(fields, list) and len(fields) >= 2
    ids = [f["field_id"] for f in fields]
    assert len(ids) == len(set(ids)), "field_id values are not unique"
    for f in fields:
        assert set(f) >= DESCRIPTOR_KEYS, f"missing keys {DESCRIPTOR_KEYS - set(f)} in {f}"
        assert f["html_type"] in HTML_TYPES, f
        assert isinstance(f["required"], bool) and isinstance(f["options"], list)
        assert f["maxlength"] is None or isinstance(f["maxlength"], int)
        assert isinstance(f["label"], str)
    assert sum(1 for f in fields if f["label"].strip()) >= len(fields) * 0.8, "too many fields without a label"


@pytest.mark.parametrize("platform", IDS, ids=IDS)
def test_maplocal_mapping_shape(page, base_url, platform, profile):
    t = _target(page, base_url, platform)
    inject(t)
    out = t.evaluate("(p) => { const f = window.ApplyForge.analyze(); return {f, m: window.ApplyForge.mapLocal(f, p)}; }", profile)
    assert {m["field_id"] for m in out["m"]} <= {f["field_id"] for f in out["f"]}
    for m in out["m"]:
        assert set(m) >= MAPPING_KEYS, m
        assert m["source"] in ("profile", "explicit", "rule", "template", "llm", "none"), m
        assert 0 <= m["confidence"] <= 1
        if m["confidence"] < 0.75 or m["source"] in ("llm", "none") or m["key"] in SENSITIVE:
            assert m["needs_review"] is True, f"contract rule violated: {m}"
        if m["key"] in SENSITIVE:
            assert m["value"] in (None, "", [], False), f"sensitive value guessed without explicit answer: {m}"
