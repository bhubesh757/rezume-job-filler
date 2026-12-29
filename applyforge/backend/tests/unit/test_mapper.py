from datetime import date

import pytest

from applyforge.ai.llm import LLMError, StubProvider
from applyforge.cache import InMemoryCache
from applyforge.fieldkeys import SENSITIVE_KEYS
from applyforge.schemas import CandidateProfile
from applyforge.schemas import FieldDescriptor as F
from applyforge.services.mapper import AIFieldMapper, profile_value
from applyforge.services.templates import TemplateStore, field_signature


class RecordingLLM:
    name = "recording"

    def __init__(self, response=None, fail=False):
        self.response = response or {"fields": []}
        self.fail = fail
        self.payloads = []

    async def complete_json(self, system, user, schema, timeout):
        self.payloads.append(user)
        if self.fail:
            raise LLMError("down")
        return self.response


def by_id(mappings):
    return {m.field_id: m for m in mappings}


async def test_rules_fill_profile_values(profile):
    fields = [
        F(field_id="fn", label="First Name"),
        F(field_id="ln", label="Last Name"),
        F(field_id="em", label="Email", html_type="email"),
        F(field_id="ph", label="Mobile", html_type="tel"),
        F(field_id="sk", label="Key Skills", html_type="textarea"),
        F(field_id="exp", label="Total Experience (Years)", html_type="number"),
    ]
    mappings, hit = await AIFieldMapper().map_fields("naukri", fields, profile)
    m = by_id(mappings)
    assert not hit
    assert m["fn"].value == "Asha" and m["fn"].source == "profile" and not m["fn"].needs_review
    assert m["ln"].value == "Verma"
    assert m["em"].value == "asha.verma@example.com"
    assert m["sk"].value == "Python, FastAPI, PostgreSQL, Redis, Docker"
    assert m["exp"].value == "4"


async def test_first_last_derived_from_full_name():
    p = CandidateProfile(full_name="Ravi Kumar Iyer")
    m = by_id(
        (
            await AIFieldMapper().map_fields(
                "generic", [F(field_id="a", label="First name"), F(field_id="b", label="Last name")], p
            )
        )[0]
    )
    assert m["a"].value == "Ravi" and m["b"].value == "Kumar Iyer"


@pytest.mark.parametrize("key", SENSITIVE_KEYS)
async def test_sensitive_keys_never_auto_filled_without_explicit_answer(key):
    labels = {
        "work_authorization": "Are you authorized to work in India?",
        "requires_sponsorship": "Need sponsorship?",
        "gender": "Gender",
        "race_ethnicity": "Race",
        "veteran_status": "Veteran status",
        "disability_status": "Disability",
        "criminal_record": "Criminal record",
        "legal_declaration": "I hereby declare",
        "privacy_consent": "Privacy policy consent",
        "age_over_18": "Are you over 18?",
    }
    llm = RecordingLLM()
    p = CandidateProfile(full_name="Asha Verma", summary="Female engineer, Indian citizen.")
    mapping = (await AIFieldMapper(llm=llm).map_fields("generic", [F(field_id="s", label=labels[key])], p))[0][0]
    assert mapping.key == key
    assert mapping.value is None and mapping.source == "none" and mapping.needs_review
    assert llm.payloads == []  # sensitive fields never reach the LLM


async def test_sensitive_uses_explicit_answer_and_matches_option(profile):
    fields = [
        F(field_id="wa", label="Are you legally authorized to work in India?", html_type="radio", options=["Yes", "No"]),
        F(field_id="sp", label="Will you require visa sponsorship?", html_type="select", options=["Select", "Yes", "No"]),
        F(field_id="g", label="Gender", html_type="select", options=["Male", "Female", "Prefer not to say"]),
    ]
    m = by_id((await AIFieldMapper().map_fields("workday", fields, profile))[0])
    assert (m["wa"].value, m["wa"].source, m["wa"].needs_review) == ("Yes", "explicit", False)
    assert m["sp"].value == "No"
    assert m["g"].value is None and m["g"].needs_review


async def test_explicit_answer_not_in_options_is_left_empty():
    p = CandidateProfile(explicit_answers={"work_authorization": "Citizen"})
    f = F(field_id="x", label="Work authorization", html_type="select", options=["Yes", "No"])
    m = (await AIFieldMapper().map_fields("generic", [f], p))[0][0]
    assert m.value is None and m.needs_review


async def test_explicit_answer_text_and_checkbox():
    p = CandidateProfile(explicit_answers={"privacy_consent": "Yes", "work_authorization": "Yes, Indian citizen"})
    fields = [
        F(field_id="c", label="I consent to the privacy policy", html_type="checkbox"),
        F(field_id="t", label="Work authorization status", html_type="text"),
        F(field_id="short", label="Work authorization status", html_type="text", maxlength=3),
    ]
    m = by_id((await AIFieldMapper().map_fields("generic", fields, p))[0])
    assert m["c"].value is True and m["c"].source == "explicit"
    assert m["t"].value == "Yes, Indian citizen"
    assert m["short"].value is None


@pytest.mark.parametrize(
    ("options", "expected"),
    [
        (["Immediate", "15 days", "1 month", "2 months", "3 months"], "2 months"),
        (["0-15 days", "30 days", "60 days", "90 days"], "60 days"),
    ],
)
async def test_notice_period_select_option_matching(profile, options, expected):
    f = F(field_id="n", label="Notice Period", html_type="select", options=options)
    m = (await AIFieldMapper().map_fields("naukri", [f], profile))[0][0]
    assert m.value == expected and not m.needs_review


async def test_select_ranges_and_bools(profile):
    fields = [
        F(field_id="e", label="Total experience", html_type="select", options=["0-1", "2-4 years", "5+"]),
        F(field_id="c", label="Current CTC", html_type="select", options=["5-10 LPA", "10-15 LPA", "15+ LPA"]),
        F(field_id="x", label="Expected CTC", html_type="select", options=["10-15 LPA", "15-20 LPA"]),
        F(field_id="r", label="Willing to relocate?", html_type="radio", options=["Yes", "No"]),
        F(field_id="l", label="Preferred location", html_type="select", options=["Bangalore", "Pune"]),
        F(field_id="d", label="Highest qualification", html_type="select", options=["B.Tech", "MCA", "MBA"]),
        F(field_id="y", label="Year of passing", html_type="select", options=["2020", "2021", "2022"]),
    ]
    m = by_id((await AIFieldMapper().map_fields("naukri", fields, profile))[0])
    assert m["e"].value == "2-4 years"
    assert m["c"].value == "10-15 LPA"
    assert m["x"].value == "15-20 LPA"
    assert m["r"].value == "Yes"
    assert m["l"].value == "Bangalore"
    assert m["d"].value == "MCA"
    assert m["y"].value == "2021"


async def test_skills_checkbox_group(profile):
    f = F(field_id="s", label="Skills", html_type="checkbox", options=["Python", "Java", "Docker"])
    m = (await AIFieldMapper().map_fields("generic", [f], profile))[0][0]
    assert m.value == ["Python", "Docker"]


async def test_relocate_checkbox_and_text(profile):
    fields = [
        F(field_id="cb", label="Willing to relocate", html_type="checkbox"),
        F(field_id="tx", label="Willing to relocate", html_type="text"),
    ]
    m = by_id((await AIFieldMapper().map_fields("generic", fields, profile))[0])
    assert m["cb"].value is True and m["tx"].value == "Yes"


async def test_maxlength_respected(profile):
    fields = [F(field_id="em", label="Email", maxlength=10), F(field_id="sk", label="Skills", maxlength=20)]
    m = by_id((await AIFieldMapper().map_fields("generic", fields, profile))[0])
    assert m["em"].value is None and m["em"].needs_review and "maxlength" in m["em"].reason
    assert len(m["sk"].value) <= 20 and m["sk"].value == "Python, FastAPI" and m["sk"].needs_review


async def test_missing_profile_value_and_files_and_free_text():
    fields = [
        F(field_id="gh", label="GitHub"),
        F(field_id="cv", label="Resume", html_type="file"),
        F(field_id="why", label="Why do you want to join us?", html_type="textarea"),
    ]
    m = by_id((await AIFieldMapper().map_fields("generic", fields, CandidateProfile()))[0])
    assert m["gh"].value is None and m["gh"].source == "none"
    assert m["cv"].key == "resume_file" and m["cv"].value is None and "file" in m["cv"].reason
    assert m["why"].key == "why_company" and "/v1/answers" in m["why"].reason


async def test_number_field_and_date_available(profile):
    fields = [
        F(field_id="ctc", label="Current CTC", html_type="number"),
        F(field_id="d", label="Earliest start date", html_type="date"),
    ]
    m = by_id((await AIFieldMapper(today=date(2026, 1, 1)).map_fields("generic", fields, profile))[0])
    assert m["ctc"].value == "12"
    assert m["d"].value == "2026-03-02"


async def test_secret_fields_never_filled(profile):
    llm = RecordingLLM()
    m = (await AIFieldMapper(llm=llm).map_fields("generic", [F(field_id="p", label="Password")], profile))[0][0]
    assert m.value is None and m.key == "unknown" and m.needs_review
    assert llm.payloads == []


async def test_unknown_goes_to_llm_without_profile_data(profile):
    llm = RecordingLLM({"fields": [{"field_id": "u", "key": "portfolio_url", "confidence": 0.95}]})
    f = F(field_id="u", label="Show us your work")
    m = (await AIFieldMapper(llm=llm).map_fields("generic", [f], profile))[0][0]
    assert m.key == "portfolio_url" and m.source == "llm" and m.needs_review
    assert m.confidence <= 0.7
    assert "asha" not in llm.payloads[0].lower()  # no profile data sent


async def test_llm_bad_keys_and_failure_are_ignored(profile):
    llm = RecordingLLM(
        {"fields": [{"field_id": "u", "key": "salary_history", "confidence": 1}, {"field_id": "zzz", "key": "email"}, "junk"]}
    )
    m = (await AIFieldMapper(llm=llm).map_fields("generic", [F(field_id="u", label="Blah")], profile))[0][0]
    assert m.key == "unknown"
    m = (await AIFieldMapper(llm=RecordingLLM(fail=True)).map_fields("generic", [F(field_id="u", label="Blah")], profile))[0][0]
    assert m.key == "unknown" and m.source == "none"


async def test_llm_sensitive_key_still_needs_explicit_answer():
    llm = RecordingLLM({"fields": [{"field_id": "u", "key": "gender", "confidence": 0.9}]})
    m = (await AIFieldMapper(llm=llm).map_fields("generic", [F(field_id="u", label="Identify as")], CandidateProfile()))[0][0]
    assert m.key == "gender" and m.value is None and m.needs_review


async def test_template_cache_hit_after_llm(profile):
    cache = InMemoryCache()
    store = TemplateStore(cache)
    llm = RecordingLLM({"fields": [{"field_id": "u", "key": "github_url", "confidence": 0.9}]})
    f = F(field_id="u", label="Code samples link")
    first, hit1 = await AIFieldMapper(templates=store, llm=llm).map_fields("lever", [f], profile)
    second, hit2 = await AIFieldMapper(templates=store, llm=RecordingLLM()).map_fields("lever", [f], profile)
    assert not hit1 and hit2
    assert second[0].source == "template" and second[0].value == profile.github_url
    assert len(llm.payloads) == 1
    stored = await cache.get(f"af:v1:tpl:lever:{field_signature('lever', f)}")
    assert stored == {"key": "github_url", "confidence": 0.7}  # signature -> key only, no values


async def test_stub_llm_classifies_by_word_overlap(profile):
    m = (await AIFieldMapper(llm=StubProvider()).map_fields("generic", [F(field_id="u", label="Graduation info")], profile))[0][0]
    assert m.source in {"llm", "none"}


def test_profile_value_empty_is_none():
    assert profile_value("email", CandidateProfile()) is None
    assert profile_value("date_available", CandidateProfile()) is None


async def test_template_store_persists_to_db_and_reloads_cache(tmp_path):
    from applyforge.db import Database

    db = Database(f"sqlite+aiosqlite:///{tmp_path}/t.db")
    await db.create_all()
    cache = InMemoryCache()
    f = F(field_id="u", label="Code samples link")
    sig = field_signature("lever", f)
    async with db.sessionmaker() as s:
        store = TemplateStore(cache, s)
        await store.put("lever", sig, "github_url", 0.7)
        await store.put("lever", sig, "portfolio_url", 0.65)  # update in place
        await store.put("lever", sig, "unknown", 0.9)  # ignored
        await s.commit()
        assert await store.invalidate_platform("lever") == 1
        assert await store.get("lever", sig) == ("portfolio_url", 0.65)  # from DB
        assert await cache.get(f"af:v1:tpl:lever:{sig}") == {"key": "portfolio_url", "confidence": 0.65}
        assert await store.get("lever", "nope") is None
    await db.dispose()
