"""Deterministic guardrails for drafted answers, ported from apps/api/src/autofill/draft.ts and made stricter.

A draft may only state what the supplied facts state. The guardrail:
  * scrubs anything that looks like contact details (email, URL, phone),
  * keeps only fact ids that were supplied,
  * BLOCKS the draft (empty answer + explanation) when it adds numbers, proper names, degrees, certifications,
    people-leadership, tenure or awards that the facts do not contain,
  * enforces the word limit and the field's maxLength.
Job descriptions are untrusted: numbers and names may echo the job text (e.g. the company name), claims may not.
"""
from __future__ import annotations

import re

DRAFT_MAX_WORDS = 150
NOT_ENOUGH = "Your profile does not have enough detail to answer this truthfully. Please answer it yourself."

EMAIL = re.compile(r"[\w.+-]+@[\w-]+(\.[\w-]+)+")
URL_RE = re.compile(r"\b(?:https?://|www\.)\S+", re.I)
PHONE = re.compile(r"\+?\d[\d\s().-]{7,}\d")


def scrub_contact(text: str) -> str:
    """Same as scrubContact() in draft.ts: phone-like runs need 10+ digits and must not look like a date range."""
    text = EMAIL.sub("[removed]", text)
    text = URL_RE.sub("[removed]", text)

    def phone(m: re.Match) -> str:
        s = m.group(0)
        return "[removed]" if len(re.findall(r"\d", s)) >= 10 and not re.match(r"^\d{4}-\d{2}\b", s) else s

    return PHONE.sub(phone, text)


def limit_length(text: str, max_words: int, max_chars: int | None = None) -> str:
    words = text.strip().split()
    out = " ".join(words[:max_words]) + "…" if len(words) > max_words else text.strip()
    if max_chars and len(out) > max_chars:
        cut = out[: max_chars - 1]
        end = max(cut.rfind(". "), cut.rfind(" "))
        out = (cut[: end + 1] if end > max_chars * 0.6 else cut).strip() + "…"
        out = out[:max_chars]
    return out


# Claim types a draft must never introduce unless the facts already state them (same list as tailoring/service.ts).
CLAIM_PATTERNS: list[tuple[str, re.Pattern]] = [
    ("a degree", re.compile(r"\b(ph\.?\s?d|doctorate|doctoral|master'?s|bachelor'?s|mba|m\.?sc|b\.?sc|degree)\b", re.I)),
    ("a certification or license", re.compile(r"\b(certified|certification|certificate|licensed|license)\b", re.I)),
    ("people leadership", re.compile(r"\b(led|lead|leading|managed|manage|managing|supervised|mentored|directed|headed|oversaw)\b[^.;]{0,40}\b(team|teams|engineers|developers|people|staff|reports|members|group)\b", re.I)),
    ("tenure or experience length", re.compile(r"\b(years?|yrs|decades?)\s+of\s+(experience|expertise)\b|\b(seasoned|veteran|expert in)\b", re.I)),
    ("an award, patent, or publication", re.compile(r"\b(award|awarded|patent|patented|published|publication)\b", re.I)),
]

NUMBER = re.compile(r"\d+(?:[.,]\d+)?%?")
COMMON_CAPS = {
    "i", "i'm", "i've", "i'd", "i'll", "my", "me", "we", "our", "you", "your", "the", "a", "an", "this", "that", "these", "those",
    "it", "in", "on", "at", "as", "for", "with", "from", "by", "to", "and", "or", "but", "so", "if", "when", "while", "since",
    "having", "working", "building", "after", "before", "during", "through", "over", "currently", "previously", "most",
    "recently", "also", "there", "here", "what", "why", "how", "which", "who", "skill", "skills", "role", "education",
    "certification", "project", "summary", "headline",
}


def _sentence_start_positions(text: str) -> set[int]:
    starts = {0}
    for m in re.finditer(r"[.!?:;\n]\s+", text):
        starts.add(m.end())
    return starts


def unsupported_names(answer: str, allowed_text: str) -> list[str]:
    """Capitalised words / acronyms that appear nowhere in the facts, question or job text (likely invented names)."""
    allowed = allowed_text.lower()
    starts = _sentence_start_positions(answer)
    found: list[str] = []
    for m in re.finditer(r"\b(?:[A-Z][a-zA-Z&'.-]+(?:\s+[A-Z][a-zA-Z&'.-]+){0,3}|[A-Z]{2,}(?:\s+[A-Z]{2,})*)\b", answer):
        phrase = m.group(0).strip(".'-")
        words = phrase.split()
        # A lone capitalised word at a sentence start is usually just the first word ("Call", "Designing").
        if m.start() in starts and len(words) == 1:
            continue
        if m.start() in starts and len(words) > 1 and words[0].lower() in COMMON_CAPS:
            phrase = " ".join(words[1:])
        if not phrase or phrase.lower() in COMMON_CAPS:
            continue
        if phrase.lower() not in allowed and phrase not in found:
            found.append(phrase)
    return found


def check_draft(answer: str, facts: list[dict], question: str, job_description: str = "") -> list[str]:
    """Returns blocking issues (empty list = the draft only restates supplied facts)."""
    fact_text = " ".join(f["text"] for f in facts)
    issues: list[str] = []
    stray = [n for n in dict.fromkeys(NUMBER.findall(answer)) if n.rstrip("%") not in fact_text and n not in job_description]
    if stray:
        issues.append(f"Mentions numbers not in your profile ({', '.join(stray[:5])}).")
    names = unsupported_names(answer, " ".join([fact_text, question, job_description]))
    if names:
        issues.append(f"Mentions names not in your profile ({', '.join(names[:5])}).")
    for label, pattern in CLAIM_PATTERNS:
        if pattern.search(answer) and not pattern.search(fact_text):
            issues.append(f"Claims {label}, which your profile facts do not state.")
    return issues


def guard_draft(raw: dict | None, facts: list[dict], question: str, job_description: str = "", max_length: int | None = None) -> dict:
    """Validates model output into the /draft response body (minus provider). Mirrors sanitizeDraft() + blocking checks."""
    data = raw if isinstance(raw, dict) else {}
    ids = {f["id"] for f in facts}
    used_raw = data.get("usedFactIds")
    used = list(dict.fromkeys(str(i) for i in used_raw if str(i) in ids)) if isinstance(used_raw, list) else []
    text = scrub_contact(data["answer"]).strip() if isinstance(data.get("answer"), str) else ""
    if data.get("needsUserInput") is True or not text:
        return {"answer": "", "usedFactIds": [], "warnings": [NOT_ENOUGH]}
    issues = check_draft(text, facts, question, job_description)
    if issues:
        return {"answer": "", "usedFactIds": [], "warnings": ["The AI draft was blocked because it went beyond your profile facts. Please answer it yourself.", *issues]}
    warnings = [] if used else ["The draft did not cite any of your profile facts. Check every claim."]
    return {"answer": limit_length(text, DRAFT_MAX_WORDS, max_length), "usedFactIds": used, "warnings": warnings}
