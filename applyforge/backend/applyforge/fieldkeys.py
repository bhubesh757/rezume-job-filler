"""Canonical field keys shared with the extension (docs/CONTRACTS.md)."""

from __future__ import annotations

from typing import Literal

IDENTITY_KEYS = (
    "first_name",
    "last_name",
    "full_name",
    "email",
    "phone",
    "phone_country_code",
    "current_location",
    "city",
    "country",
    "linkedin_url",
    "github_url",
    "portfolio_url",
)
DOC_KEYS = ("resume_file", "cover_letter_file", "cover_letter_text")
WORK_KEYS = (
    "current_company",
    "current_title",
    "total_experience_years",
    "skills",
    "notice_period_days",
    "current_ctc_lpa",
    "expected_ctc_lpa",
    "willing_to_relocate",
    "date_available",
    "preferred_location",
)
EDUCATION_KEYS = ("education_degree", "education_school", "graduation_year")
FREE_TEXT_KEYS = ("why_company", "why_role", "about_you", "additional_info", "how_did_you_hear")
SENSITIVE_KEYS = (
    "work_authorization",
    "requires_sponsorship",
    "gender",
    "race_ethnicity",
    "veteran_status",
    "disability_status",
    "criminal_record",
    "legal_declaration",
    "privacy_consent",
    "age_over_18",
)
UNKNOWN = "unknown"

ALL_KEYS: tuple[str, ...] = (
    *IDENTITY_KEYS,
    *DOC_KEYS,
    *WORK_KEYS,
    *EDUCATION_KEYS,
    *FREE_TEXT_KEYS,
    *SENSITIVE_KEYS,
    UNKNOWN,
)
SENSITIVE_SET = frozenset(SENSITIVE_KEYS)
FREE_TEXT_SET = frozenset((*FREE_TEXT_KEYS, "cover_letter_text"))
FILE_KEYS = frozenset(("resume_file", "cover_letter_file"))

FieldKey = Literal[
    "first_name",
    "last_name",
    "full_name",
    "email",
    "phone",
    "phone_country_code",
    "current_location",
    "city",
    "country",
    "linkedin_url",
    "github_url",
    "portfolio_url",
    "resume_file",
    "cover_letter_file",
    "cover_letter_text",
    "current_company",
    "current_title",
    "total_experience_years",
    "skills",
    "notice_period_days",
    "current_ctc_lpa",
    "expected_ctc_lpa",
    "willing_to_relocate",
    "date_available",
    "preferred_location",
    "education_degree",
    "education_school",
    "graduation_year",
    "why_company",
    "why_role",
    "about_you",
    "additional_info",
    "how_did_you_hear",
    "work_authorization",
    "requires_sponsorship",
    "gender",
    "race_ethnicity",
    "veteran_status",
    "disability_status",
    "criminal_record",
    "legal_declaration",
    "privacy_consent",
    "age_over_18",
    "unknown",
]

SensitiveKey = Literal[
    "work_authorization",
    "requires_sponsorship",
    "gender",
    "race_ethnicity",
    "veteran_status",
    "disability_status",
    "criminal_record",
    "legal_declaration",
    "privacy_consent",
    "age_over_18",
]

APPLICATION_STATUSES = ("draft", "filled", "approved", "submitted", "unverified", "failed", "withdrawn")
ApplicationStatus = Literal["draft", "filled", "approved", "submitted", "unverified", "failed", "withdrawn"]

REVIEW_THRESHOLD = 0.75


def needs_review(key: str, source: str, confidence: float) -> bool:
    """Contract rule: review when confidence < 0.75, source llm/none, or SENSITIVE without explicit answer."""
    if confidence < REVIEW_THRESHOLD or source in {"llm", "none"}:
        return True
    return key in SENSITIVE_SET and source != "explicit"
