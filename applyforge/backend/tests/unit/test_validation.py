import pytest

from applyforge.schemas import FieldDescriptor as F
from applyforge.services.validation import ValidationEngine

V = ValidationEngine()


def codes(fields, values):
    return [(i.field_id, i.code, i.severity) for i in V.validate(fields, values)]


def test_required_missing_and_present():
    f = [F(field_id="a", label="Name", required=True)]
    assert codes(f, {}) == [("a", "required", "error")]
    assert codes(f, {"a": "  "}) == [("a", "required", "error")]
    assert codes(f, {"a": "Asha"}) == []


def test_required_file_is_warning():
    assert codes([F(field_id="cv", html_type="file", required=True)], {}) == [("cv", "required_file", "warning")]


@pytest.mark.parametrize(
    ("html_type", "value", "code"),
    [
        ("email", "not-an-email", "invalid_email"),
        ("email", "a@b.co", None),
        ("tel", "12ab", "invalid_phone"),
        ("tel", "+91 90000 12345", None),
        ("tel", "123", "invalid_phone"),
        ("url", "ftp://x", "invalid_url"),
        ("url", "https://github.com/x", None),
        ("number", "12.5", None),
        ("number", "twelve", "invalid_number"),
        ("date", "2026-01-31", None),
        ("date", "31/01/2026", "invalid_date"),
    ],
)
def test_formats(html_type, value, code):
    result = codes([F(field_id="x", html_type=html_type)], {"x": value})
    assert result == ([] if code is None else [("x", code, "error")])


def test_maxlength():
    assert codes([F(field_id="x", maxlength=3)], {"x": "abcd"}) == [("x", "maxlength", "error")]


def test_select_membership():
    f = [F(field_id="s", html_type="select", options=["Select", "Yes", "No"])]
    assert codes(f, {"s": "Maybe"}) == [("s", "invalid_option", "error")]
    assert codes(f, {"s": "Yes"}) == []


def test_checkbox_values():
    group = [F(field_id="g", html_type="checkbox", options=["Python", "Go"])]
    assert codes(group, {"g": ["Python", "Rust"]}) == [("g", "invalid_option", "error")]
    single = [F(field_id="c", html_type="checkbox", required=True)]
    assert codes(single, {"c": False}) == [("c", "required", "error")]
    assert codes(single, {"c": "yes"}) == [("c", "invalid_checkbox", "error")]
    assert codes(single, {"c": True}) == []


def test_unknown_field_warning():
    assert codes([], {"ghost": "x"}) == [("ghost", "unknown_field", "warning")]
