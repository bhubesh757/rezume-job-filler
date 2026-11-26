"""Request models mirroring the zod schemas in apps/api (classify.ts, draft.ts, validation.ts).

Top-level request objects are strict (unknown fields rejected), nested objects drop unknown keys, like zod's defaults.
"""
from __future__ import annotations

from typing import Annotated, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

MAX_CLASSIFY_FIELDS = 40
MAX_FACTS = 30
MAX_JOB_CHARS = 4_000


def Str(max_length: int, min_length: int = 0, strip: bool = False):  # noqa: N802 - type factory
    return Annotated[str, StringConstraints(max_length=max_length, min_length=min_length, strip_whitespace=strip)]


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Loose(BaseModel):
    model_config = ConfigDict(extra="ignore")


# ---------- job skills ----------

MAX_SKILLS_TEXT = 40_000


class SkillsRequest(Strict):
    text: Str(MAX_SKILLS_TEXT, 20, strip=True)
    title: Optional[Str(300)] = None


# ---------- classify ----------

class ClassifyField(Loose):
    id: Str(120, 1)
    question: Str(300)
    kind: Literal["text", "textarea", "select", "radio", "checkbox", "combobox"]
    options: Optional[Annotated[list[Str(120)], Field(max_length=60)]] = None


class ClassifyRequest(Strict):
    fields: Annotated[list[ClassifyField], Field(min_length=1, max_length=MAX_CLASSIFY_FIELDS)]


# ---------- draft ----------

class Fact(Loose):
    id: Str(80, 1)
    text: Str(600, 1, strip=True)


class SavedAnswer(Loose):
    id: Str(80, 1)
    question: Str(300, 1, strip=True)
    answer: Str(2_000, 1, strip=True)


class DraftRequest(Strict):
    question: Str(300, 3, strip=True)
    maxLength: Optional[Annotated[int, Field(ge=20, le=10_000, strict=True)]] = None
    jobDescription: Optional[Str(MAX_JOB_CHARS * 2)] = None
    facts: Annotated[list[Fact], Field(min_length=1, max_length=MAX_FACTS)]
    # Python-service extension (the Node route's strict schema never forwards it): the user's own saved answers,
    # the only allowed source for sensitive / EEO / declaration questions.
    savedAnswers: Optional[Annotated[list[SavedAnswer], Field(max_length=50)]] = None


# ---------- tailor (ResumeProfile) ----------

Id = Str(128, 1)
Confidence = Literal["high", "medium", "low"]


class FactBase(Loose):
    id: Id
    sourceType: Literal["user", "import", "generated"]
    sourceLabel: Optional[Str(300)] = None
    confidence: Confidence


class Bullet(FactBase):
    text: Str(10_000)
    sourceFactIds: Annotated[list[Id], Field(max_length=30)]


class Link(Loose):
    label: Str(100)
    url: Str(1_000)


class Contact(Loose):
    fullName: Str(300)
    email: Optional[Str(500)] = None
    phone: Optional[Str(100)] = None
    location: Optional[Str(300)] = None
    website: Optional[Str(1_000)] = None
    links: Annotated[list[Link], Field(max_length=40)]


class Skill(FactBase):
    name: Str(200)
    category: Optional[Str(200)] = None


class Experience(Loose):
    id: Id
    title: Str(300)
    employer: Str(300)
    location: Optional[Str(300)] = None
    startDate: Optional[Str(80)] = None
    endDate: Optional[Str(80)] = None
    current: Optional[bool] = None
    bullets: Annotated[list[Bullet], Field(max_length=100)]


class Education(Loose):
    id: Id
    institution: Str(300)
    degree: Optional[Str(300)] = None
    field: Optional[Str(300)] = None
    startDate: Optional[Str(80)] = None
    endDate: Optional[Str(80)] = None
    details: Optional[Str(10_000)] = None


class Certification(FactBase):
    name: Str(300)
    issuer: Optional[Str(300)] = None
    date: Optional[Str(80)] = None


class Project(FactBase):
    name: Str(300)
    details: Optional[Str(10_000)] = None
    url: Optional[Str(1_000)] = None


class CustomSection(Loose):
    id: Id
    title: Str(200)
    items: Annotated[list[Bullet], Field(max_length=100)]


class Profile(Loose):
    schemaVersion: Literal[1]
    id: Id
    updatedAt: Str(80)
    contact: Contact
    headline: Optional[Str(500)] = None
    summary: Optional[Bullet] = None
    skills: Annotated[list[Skill], Field(max_length=300)]
    experience: Annotated[list[Experience], Field(max_length=100)]
    education: Annotated[list[Education], Field(max_length=100)]
    certifications: Annotated[list[Certification], Field(max_length=100)]
    projects: Annotated[list[Project], Field(max_length=100)]
    customSections: Annotated[list[CustomSection], Field(max_length=40)]


class TailoringRequest(Strict):
    profile: Profile
    jobDescription: Str(40_000, 20)
    jobTitle: Optional[Str(300)] = None
