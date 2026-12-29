"""Deterministic guard for drafted answers (adapted from the owner's rezume-job-filler guardrails).

A draft may only state what the profile facts state. It is BLOCKED when it introduces numbers, proper names
(employers, schools), degrees, certifications, tenure, people leadership, awards, or vocabulary skills that the facts
do not contain. Contact details are scrubbed; length is limited to maxlength.
"""

from __future__ import annotations

import re

from ..services.skills_vocab import extract_skills

EMAIL = re.compile(r"[\w.+-]+@[\w-]+(\.[\w-]+)+")
URL_RE = re.compile(r"\b(?:https?://|www\.)\S+", re.I)
PHONE = re.compile(r"\+?\d[\d\s().-]{7,}\d")
NUMBER = re.compile(r"\d+(?:[.,]\d+)?%?")

CLAIM_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    (
        "a degree",
        re.compile(
            r"\b(ph\.?\s?d|doctorate|master'?s|bachelor'?s|mba|mca|bca|b\.?\s?tech|m\.?\s?tech|m\.?sc"
            r"|b\.?sc|degree)\b",
            re.I,
        ),
    ),
    ("a certification or license", re.compile(r"\b(certified|certification|certificate|licensed|license)\b", re.I)),
    (
        "people leadership",
        re.compile(
            r"\b(led|lead|leading|managed|manage|managing|supervised|mentored|directed|headed"
            r"|oversaw)\b[^.;]{0,40}\b(team|teams|engineers|developers|people|staff|reports"
            r"|members|group)\b",
            re.I,
        ),
    ),
    (
        "tenure or experience length",
        re.compile(
            r"\b(years?|yrs|decades?)\s+of\s+(experience|expertise)\b"
            r"|\b(seasoned|veteran|expert in)\b",
            re.I,
        ),
    ),
    ("an award, patent, or publication", re.compile(r"\b(award|awarded|patent|patented|published|publication)\b", re.I)),
]

COMMON_CAPS = {
    "i",
    "i'm",
    "i've",
    "i'd",
    "i'll",
    "my",
    "me",
    "we",
    "our",
    "you",
    "your",
    "the",
    "a",
    "an",
    "this",
    "that",
    "these",
    "it",
    "in",
    "on",
    "at",
    "as",
    "for",
    "with",
    "from",
    "by",
    "to",
    "and",
    "or",
    "but",
    "so",
    "if",
    "when",
    "while",
    "since",
    "having",
    "working",
    "building",
    "after",
    "before",
    "during",
    "through",
    "over",
    "currently",
    "previously",
    "most",
    "recently",
    "also",
    "there",
    "here",
    "what",
    "why",
    "how",
    "which",
    "who",
    "skills",
    "role",
    "education",
    "core",
    "thank",
    "thanks",
    "yes",
    "no",
    "dear",
    "hello",
    "hi",
    "regards",
}


def scrub_contact(text: str) -> str:
    text = EMAIL.sub("[removed]", text)
    text = URL_RE.sub("[removed]", text)

    def phone(m: re.Match[str]) -> str:
        s = m.group(0)
        return "[removed]" if len(re.findall(r"\d", s)) >= 10 and not re.match(r"^\d{4}-\d{2}\b", s) else s

    return PHONE.sub(phone, text)


def truncate(text: str, max_chars: int | None) -> str:
    """Cut at a sentence or word boundary so the result is <= max_chars."""
    text = text.strip()
    if not max_chars or len(text) <= max_chars:
        return text
    cut = text[:max_chars]
    sentence = max(cut.rfind(". "), cut.rfind("! "), cut.rfind("? "))
    if sentence >= max_chars * 0.5:
        return cut[: sentence + 1].strip()
    space = cut.rfind(" ")
    return (cut[:space] if space >= max_chars * 0.5 else cut).rstrip(" ,;:")[:max_chars]


def _sentence_starts(text: str) -> set[int]:
    starts = {0}
    for m in re.finditer(r"[.!?:;\n]\s+", text):
        starts.add(m.end())
    return starts


_WORD = r"[A-Z][a-zA-Z&'-]*(?:\.[A-Za-z]+)*"
NAME = re.compile(rf"\b(?:{_WORD}(?:[ \t]+{_WORD}){{0,3}}|[A-Z]{{2,}}(?:[ \t]+[A-Z]{{2,}})*)\b")


def unsupported_names(answer: str, allowed_text: str) -> list[str]:
    allowed = allowed_text.lower()
    starts = _sentence_starts(answer)
    found: list[str] = []
    for m in NAME.finditer(answer):
        phrase = m.group(0).strip(".'-")
        words = phrase.split()
        if m.start() in starts and len(words) == 1:
            continue
        if m.start() in starts and len(words) > 1 and words[0].lower() in COMMON_CAPS:
            phrase = " ".join(words[1:])
        if not phrase or phrase.lower() in COMMON_CAPS:
            continue
        if phrase.lower() not in allowed and phrase not in found:
            found.append(phrase)
    return found


def check_answer(
    answer: str,
    fact_texts: list[str],
    question: str,
    job_title: str = "",
    job_company: str = "",
    profile_skills: list[str] | None = None,
) -> list[str]:
    """Blocking issues; [] means the draft only restates profile facts."""
    facts = " ".join(fact_texts)
    issues: list[str] = []
    numbers = [n for n in dict.fromkeys(NUMBER.findall(answer)) if n.rstrip("%") not in facts and n not in question]
    if numbers:
        issues.append(f"numbers not in profile: {', '.join(numbers[:5])}")
    names = unsupported_names(answer, " ".join([facts, question, job_title, job_company]))
    if names:
        issues.append(f"names not in profile: {', '.join(names[:5])}")
    for label, pattern in CLAIM_PATTERNS:
        if pattern.search(answer) and not pattern.search(facts):
            issues.append(f"claims {label} not in profile")
    have = {s.lower() for s in extract_skills(facts)} | {s.lower() for s in (profile_skills or [])}
    claimed = [s for s in extract_skills(answer) if s.lower() not in have]
    if claimed:
        issues.append(f"skills not in profile: {', '.join(claimed[:5])}")
    return issues
