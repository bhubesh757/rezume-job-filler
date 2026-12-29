"""Choose the closest select/radio option for a profile value (yes/no, numeric ranges, text similarity)."""

from __future__ import annotations

import difflib
import math
import re

YES = {"yes", "y", "true", "i am", "i do", "i will", "willing", "open to", "sure", "agree"}
NO = {"no", "n", "false", "i am not", "i do not", "i don't", "not willing", "never", "disagree"}
PLACEHOLDER = re.compile(r"^\s*(-+\s*)?(select|choose|please select|pick)\b.*$|^\s*-*\s*$", re.I)

Range = tuple[float, float]


def _norm(text: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9+.#-]+", " ", text.lower().replace("–", "-").replace("—", "-"))).strip()


def real_options(options: list[str]) -> list[str]:
    return [o for o in options if not PLACEHOLDER.match(o.strip())]


def match_bool(value: bool, options: list[str]) -> tuple[str | None, float]:
    wanted = YES if value else NO
    other = NO if value else YES
    for option in real_options(options):
        n = _norm(option)
        if n in wanted or (any(n.startswith(w + " ") for w in wanted) and not any(n.startswith(w + " ") for w in other)):
            return option, 1.0
    for option in real_options(options):
        n = _norm(option)
        if value and re.search(r"\b(yes|willing|open)\b", n) and not re.search(r"\b(not|no)\b", n):
            return option, 0.85
        if not value and re.search(r"\b(no|not)\b", n):
            return option, 0.85
    return None, 0.0


_UNIT_DAYS = {"day": 1, "days": 1, "week": 7, "weeks": 7, "month": 30, "months": 30, "mon": 30, "mo": 30}


def parse_days_range(option: str) -> Range | None:
    """'Immediate' -> (0,0); '15 days or less' -> (0,15); '1 month' -> (30,30); '2-3 months' -> (60,90);
    'More than 3 months' -> (91, inf); '60 days' -> (60,60); 'Serving notice' -> (0,30)."""
    n = _norm(option)
    if re.search(r"immediate|immediately|currently serving|serving notice|already serving|\b0 days|no notice", n):
        return (0.0, 0.0) if "serving" not in n else (0.0, 30.0)
    m = re.search(r"(\d+(?:\.\d+)?)\s*(?:-|to)\s*(\d+(?:\.\d+)?)\s*(day|days|week|weeks|month|months|mon|mo)\b", n)
    if m:
        unit = _UNIT_DAYS[m.group(3)]
        return float(m.group(1)) * unit, float(m.group(2)) * unit
    m = re.search(r"(\d+(?:\.\d+)?)\s*(day|days|week|weeks|month|months|mon|mo)\b", n)
    if not m:
        return None
    days = float(m.group(1)) * _UNIT_DAYS[m.group(2)]
    if re.search(r"\b(more than|above|over|greater than|beyond)\b|\+", n):
        return days + 1, math.inf
    if re.search(r"\b(or less|less than|within|upto|up to|below|under|max)\b", n):
        return 0.0, days
    return days, days


def parse_number_range(option: str) -> Range | None:
    """'0-1 years' -> (0,1); '5+ years' -> (5,inf); '10 to 15 LPA' -> (10,15); 'Less than 2' -> (0,2); '3' -> (3,3)."""
    n = _norm(option).replace(",", "")
    m = re.search(r"(\d+(?:\.\d+)?)\s*(?:-|to)\s*(\d+(?:\.\d+)?)", n)
    if m:
        return float(m.group(1)), float(m.group(2))
    m = re.search(r"(\d+(?:\.\d+)?)", n)
    if not m:
        return (0.0, 0.0) if re.search(r"\bfresher\b|no experience", n) else None
    value = float(m.group(1))
    if "+" in n or re.search(r"\b(more than|above|over|greater than|and above|or more|plus)\b", n):
        return value, math.inf
    if re.search(r"\b(less than|under|below|upto|up to|or less|within)\b", n):
        return 0.0, value
    return value, value


def match_range(value: float, options: list[str], parser=parse_number_range) -> tuple[str | None, float]:
    best: tuple[float, str] | None = None
    for option in real_options(options):
        rng = parser(option)
        if rng is None:
            continue
        low, high = rng
        if low <= value <= high:
            exact = low == high == value
            return option, 1.0 if exact or high != math.inf or low == value else 0.95
        distance = min(abs(value - low), abs(value - high))
        if best is None or distance < best[0]:
            best = (distance, option)
    if best is None:
        return None, 0.0
    distance, option = best
    return option, max(0.5, 0.85 - 0.05 * distance)


CITY_ALIASES = {
    "bangalore": "bengaluru",
    "bombay": "mumbai",
    "gurgaon": "gurugram",
    "madras": "chennai",
    "calcutta": "kolkata",
    "new delhi": "delhi",
    "delhi ncr": "delhi",
    "trivandrum": "thiruvananthapuram",
    "poona": "pune",
    "mysore": "mysuru",
    "baroda": "vadodara",
    "cochin": "kochi",
}


def _alias(text: str) -> str:
    out = text
    for old, new in CITY_ALIASES.items():
        out = re.sub(rf"\b{old}\b", new, out)
    return out


def match_text(value: str, options: list[str]) -> tuple[str | None, float]:
    target = _norm(value)
    aliased = _alias(target)
    if not target:
        return None, 0.0
    candidates = real_options(options)
    for option in candidates:
        if _norm(option) == target:
            return option, 1.0
    for option in candidates:
        if _alias(_norm(option)) == aliased:
            return option, 0.95
    for option in candidates:
        n = _alias(_norm(option))
        if n and (re.search(rf"\b{re.escape(aliased)}\b", n) or re.search(rf"\b{re.escape(n)}\b", aliased)):
            return option, 0.9
    scored = [(difflib.SequenceMatcher(None, target, _norm(o)).ratio(), o) for o in candidates]
    scored.sort(reverse=True)
    if scored and scored[0][0] >= 0.6:
        return scored[0][1], round(scored[0][0], 2)
    return None, 0.0
