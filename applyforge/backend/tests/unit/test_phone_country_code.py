"""Phone country-code controls get their own key and a dial code from the profile, never the phone number."""

import pytest

from applyforge.fieldkeys import ALL_KEYS, IDENTITY_KEYS
from applyforge.schemas import CandidateProfile
from applyforge.schemas import FieldDescriptor as F
from applyforge.services.field_classifier import FieldClassifier
from applyforge.services.mapper import AIFieldMapper, dial_code

C = FieldClassifier()
OPTIONS = ["Select an option", "India (+91)", "United States (+1)", "United Kingdom (+44)", "Singapore (+65)"]


def test_key_is_canonical():
    assert "phone_country_code" in IDENTITY_KEYS and "phone_country_code" in ALL_KEYS


@pytest.mark.parametrize(
    "label,name",
    [
        ("Phone country code", ""),
        ("Country Code", ""),
        ("Country / dialling code", ""),
        ("ISD code", ""),
        ("", "phoneNumber-country"),
    ],
)
def test_country_code_controls(label, name):
    r = C.classify(F(field_id="f", label=label, name=name, html_type="select", options=OPTIONS))
    assert r.key == "phone_country_code" and not r.blocked_reason


@pytest.mark.parametrize(
    "label,key", [("Mobile number (include country code)", "phone"), ("Country", "country"), ("Phone", "phone")]
)
def test_neighbours_keep_their_keys(label, key):
    assert C.classify(F(field_id="f", label=label)).key == key


def test_dial_code_from_country_then_phone_prefix():
    assert dial_code("India", "") == "91"
    assert dial_code("United States", "+44 20 7946 0000") == "1"
    assert dial_code("", "+44 20 7946 0000") == "44"
    assert dial_code("Atlantis", "98765 43210") is None


async def test_mapper_picks_the_dial_code_option():
    p = CandidateProfile(country="India", phone="+91 98765 43210")
    fields = [
        F(field_id="cc", label="Phone country code", html_type="select", options=OPTIONS),
        F(field_id="cc_text", label="Country code", html_type="text"),
    ]
    mappings, _ = await AIFieldMapper().map_fields("linkedin", fields, p)
    by_id = {m.field_id: m for m in mappings}
    assert by_id["cc"].key == "phone_country_code" and by_id["cc"].value == "India (+91)"
    assert by_id["cc_text"].value == "+91"
    assert "98765" not in str(by_id["cc"].value)


async def test_unknown_country_is_left_for_review():
    p = CandidateProfile(country="Atlantis", phone="98765 43210")
    f = F(field_id="cc", label="Phone country code", html_type="select", options=OPTIONS)
    m = (await AIFieldMapper().map_fields("linkedin", [f], p))[0][0]
    assert m.value is None and m.needs_review
