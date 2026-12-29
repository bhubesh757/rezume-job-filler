"""Pydantic request/response models (docs/CONTRACTS.md) with size limits."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from .fieldkeys import SENSITIVE_SET, ApplicationStatus, FieldKey

MAX_DESCRIPTION = 50_000
MAX_FIELDS = 300

Str200 = Annotated[str, Field(max_length=200)]
Str300 = Annotated[str, Field(max_length=300)]
Str1000 = Annotated[str, Field(max_length=1000)]
Url = Annotated[str, Field(max_length=2048)]

HtmlType = Literal["text", "email", "tel", "url", "number", "textarea", "select", "radio", "checkbox", "combobox", "file", "date"]
Source = Literal["profile", "explicit", "rule", "template", "llm", "none"]


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


# ---------- auth ----------


class Credentials(_Strict):
    email: Annotated[str, Field(min_length=3, max_length=320, pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")]
    password: Annotated[str, Field(min_length=8, max_length=128)]

    @field_validator("email")
    @classmethod
    def _lower(cls, value: str) -> str:
        return value.lower()


class RegisterOut(BaseModel):
    user_id: str


class TokenOut(BaseModel):
    access_token: str
    token_type: Literal["bearer"] = "bearer"
    expires_in: int


# ---------- profile ----------


class Education(BaseModel):
    model_config = ConfigDict(extra="ignore")
    degree: Str200 = ""
    school: Str300 = ""
    graduation_year: int | None = Field(default=None, ge=1950, le=2100)


class CandidateProfile(BaseModel):
    model_config = ConfigDict(extra="ignore", str_strip_whitespace=True)
    full_name: Str200 = ""
    first_name: Str200 = ""
    last_name: Str200 = ""
    email: Annotated[str, Field(max_length=320)] = ""
    phone: Annotated[str, Field(max_length=40)] = ""
    current_location: Str200 = ""
    city: Str200 = ""
    country: Str200 = ""
    preferred_locations: Annotated[list[Str200], Field(max_length=50)] = []
    linkedin_url: Url = ""
    github_url: Url = ""
    portfolio_url: Url = ""
    current_company: Str300 = ""
    current_title: Str300 = ""
    total_experience_years: float | None = Field(default=None, ge=0, le=70)
    skills: Annotated[list[Str200], Field(max_length=300)] = []
    target_roles: Annotated[list[Str200], Field(max_length=50)] = []
    education: Annotated[list[Education], Field(max_length=20)] = []
    current_ctc_lpa: float | None = Field(default=None, ge=0, le=10_000)
    expected_ctc_lpa: Annotated[str, Field(max_length=100)] | None = None
    notice_period_days: int | None = Field(default=None, ge=0, le=365)
    willing_to_relocate: bool | None = None
    summary: Annotated[str, Field(max_length=5000)] = ""
    explicit_answers: dict[str, Annotated[str, Field(max_length=500)]] = {}

    @field_validator("explicit_answers")
    @classmethod
    def _only_sensitive(cls, value: dict[str, str]) -> dict[str, str]:
        bad = sorted(set(value) - SENSITIVE_SET)
        if bad:
            raise ValueError(f"explicit_answers accepts only SENSITIVE keys; got {bad}")
        return value

    @field_validator("expected_ctc_lpa", mode="before")
    @classmethod
    def _num_to_str(cls, value: object) -> object:
        return str(value) if isinstance(value, int | float) and not isinstance(value, bool) else value


# ---------- resumes ----------


class ResumeTextIn(_Strict):
    text: Annotated[str, Field(min_length=1, max_length=200_000)]
    filename: Annotated[str, Field(max_length=255)] = "resume.txt"


class EducationParsed(BaseModel):
    degree: str
    school: str = ""
    graduation_year: int | None = None


class ParsedResume(BaseModel):
    skills: list[str] = []
    emails: list[str] = []
    phones: list[str] = []
    education: list[EducationParsed] = []
    experience_years: float | None = None
    links: list[str] = []


class ResumeOut(BaseModel):
    resume_id: str
    parsed: ParsedResume


class ResumeSummary(BaseModel):
    resume_id: str
    filename: str
    created_at: datetime


# ---------- jobs / match ----------


class JobIn(_Strict):
    url: Annotated[Url, Field(min_length=8)]
    title: Str300 = ""
    company: Str300 = ""
    location: Str300 = ""
    description: Annotated[str, Field(max_length=MAX_DESCRIPTION)] = ""
    platform: Annotated[str, Field(max_length=50)] = "generic"

    @field_validator("url")
    @classmethod
    def _http(cls, value: str) -> str:
        if not value.lower().startswith(("http://", "https://")):
            raise ValueError("url must be http(s)")
        return value


class JobOut(BaseModel):
    job_id: str
    job_url_hash: str
    cached: bool


class MatchIn(_Strict):
    job_id: Str200


class MatchOut(BaseModel):
    score: int = Field(ge=0, le=100)
    matched: list[str]
    missing: list[str]


# ---------- tailoring / cover letter ----------


class TailorEdit(BaseModel):
    section: str
    before: str
    after: str
    reason: str


class TailorOut(BaseModel):
    summary: str
    skills: list[str]
    missing: list[str]
    resume_text: str
    issues: list[str] = []
    edits: list[TailorEdit] = []


class CoverLetterOut(BaseModel):
    text: str
    needs_review: bool = True
    issues: list[str] = []


# ---------- forms ----------


class FieldDescriptor(BaseModel):
    model_config = ConfigDict(extra="ignore", str_strip_whitespace=True)
    field_id: Annotated[str, Field(min_length=1, max_length=200)]
    label: Str1000 = ""
    name: Str300 = ""
    html_type: HtmlType = "text"
    required: bool = False
    options: Annotated[list[Str300], Field(max_length=500)] = []
    maxlength: int | None = Field(default=None, ge=0, le=1_000_000)
    placeholder: Annotated[str, Field(max_length=500)] = ""
    section: Str300 = ""


class MapIn(_Strict):
    platform: Annotated[str, Field(max_length=50)] = "generic"
    url: Url = ""
    fields: Annotated[list[FieldDescriptor], Field(max_length=MAX_FIELDS)]


class Mapping(BaseModel):
    field_id: str
    key: FieldKey
    value: str | list[str] | bool | None
    source: Source
    confidence: float = Field(ge=0, le=1)
    needs_review: bool
    reason: str = ""


class MapOut(BaseModel):
    mappings: list[Mapping]
    template_hit: bool


# ---------- answers ----------


class Question(_Strict):
    field_id: Annotated[str, Field(min_length=1, max_length=200)]
    label: Annotated[str, Field(min_length=1, max_length=2000)]
    maxlength: int | None = Field(default=None, ge=1, le=100_000)


class AnswersIn(_Strict):
    job_id: Str200 | None = None
    questions: Annotated[list[Question], Field(min_length=1, max_length=50)]


class AnswerOut(BaseModel):
    field_id: str
    text: str
    confidence: float
    needs_review: bool
    grounding: list[str]


class AnswersOut(BaseModel):
    answers: list[AnswerOut]


# ---------- validate ----------


class ValidateIn(_Strict):
    fields: Annotated[list[FieldDescriptor], Field(max_length=MAX_FIELDS)]
    values: dict[str, Any] = {}

    @field_validator("values")
    @classmethod
    def _limit(cls, value: dict[str, Any]) -> dict[str, Any]:
        if len(value) > MAX_FIELDS:
            raise ValueError(f"at most {MAX_FIELDS} values")
        return value


class Issue(BaseModel):
    field_id: str
    code: str
    message: str
    severity: Literal["error", "warning"]


class ValidateOut(BaseModel):
    ok: bool
    issues: list[Issue]


# ---------- applications ----------


class ApplicationIn(_Strict):
    job_url: Annotated[Url, Field(min_length=8)]
    company: Str300 = ""
    title: Str300 = ""
    platform: Annotated[str, Field(max_length=50)] = "generic"
    form_fingerprint: Annotated[str, Field(max_length=128)] = ""
    status: ApplicationStatus = "draft"
    approved_at: datetime | None = None
    override_duplicate: bool = False


class ApplicationPatch(_Strict):
    status: ApplicationStatus


class ApplicationOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    job_url: str
    job_url_hash: str
    company: str
    title: str
    platform: str
    form_fingerprint: str
    status: ApplicationStatus
    approved_at: datetime | None
    attempt: int
    created_at: datetime
    updated_at: datetime


# ---------- settings ----------


class LLMKeyIn(_Strict):
    provider: Literal["gemini", "openai", "azure"]
    api_key: Annotated[str, Field(min_length=8, max_length=512)]
