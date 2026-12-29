import math

import pytest

from applyforge.services.options import (
    match_bool,
    match_range,
    match_text,
    parse_days_range,
    parse_number_range,
    real_options,
)

NOTICE = ["Select", "Immediate", "15 days or less", "1 month", "2 months", "3 months", "More than 3 months"]


@pytest.mark.parametrize(
    ("days", "expected"),
    [(0, "Immediate"), (10, "15 days or less"), (30, "1 month"), (60, "2 months"), (90, "3 months"), (120, "More than 3 months")],
)
def test_notice_period_months(days, expected):
    assert match_range(days, NOTICE, parse_days_range)[0] == expected


def test_notice_period_days_options():
    assert match_range(60, ["Immediate", "30 days", "60 days", "90 days"], parse_days_range) == ("60 days", 1.0)


def test_notice_between_options_is_low_confidence():
    option, score = match_range(45, ["1 month", "2 months"], parse_days_range)
    assert option in {"1 month", "2 months"} and score < 0.75


@pytest.mark.parametrize(
    ("text", "rng"),
    [
        ("Immediate", (0, 0)),
        ("2-3 months", (60, 90)),
        ("60 days", (60, 60)),
        ("Serving notice period", (0, 30)),
        ("1 week", (7, 7)),
        ("Flexible", None),
    ],
)
def test_parse_days(text, rng):
    assert parse_days_range(text) == rng


@pytest.mark.parametrize(
    ("text", "rng"),
    [
        ("0-1 years", (0, 1)),
        ("5+ years", (5, math.inf)),
        ("10 to 15 LPA", (10, 15)),
        ("Less than 2 years", (0, 2)),
        ("Fresher", (0, 0)),
        ("3", (3, 3)),
        ("n/a", None),
    ],
)
def test_parse_numbers(text, rng):
    assert parse_number_range(text) == rng


def test_experience_and_ctc_ranges():
    assert match_range(4, ["0-1 years", "2-4 years", "5+ years"])[0] == "2-4 years"
    assert match_range(7, ["0-1 years", "2-4 years", "5+ years"])[0] == "5+ years"
    assert match_range(12, ["5-10 LPA", "10-15 LPA", "15+ LPA"])[0] == "10-15 LPA"
    assert match_range(3, ["Select"]) == (None, 0.0)


def test_bool_matching():
    assert match_bool(True, ["Yes", "No"]) == ("Yes", 1.0)
    assert match_bool(False, ["Yes, I am willing", "No, I am not"])[0] == "No, I am not"
    assert match_bool(True, ["Open to relocation", "Not open"])[0] == "Open to relocation"
    assert match_bool(True, ["Maybe"]) == (None, 0.0)


def test_text_matching_with_city_aliases():
    assert match_text("Bengaluru", ["Bangalore", "Mumbai"]) == ("Bangalore", 0.95)
    assert match_text("Gurgaon", ["Gurugram (Haryana)", "Delhi"])[0] == "Gurugram (Haryana)"
    assert match_text("MCA", ["B.Tech", "MCA", "MBA"]) == ("MCA", 1.0)
    assert match_text("Pune", ["Chennai", "Kolkata"]) == (None, 0.0)
    assert match_text("", ["x"]) == (None, 0.0)


def test_fuzzy_text_matching():
    option, score = match_text("Master of Computer Applications", ["Master of Computer Application", "Bachelor"])
    assert option == "Master of Computer Application" and score >= 0.9


def test_placeholders_removed():
    assert real_options(["Select...", "-- choose --", "", "Yes"]) == ["Yes"]
