import json

import pytest

from applyforge.ai.guardrails import check_answer, scrub_contact, truncate, unsupported_names
from applyforge.ai.llm import LLMError, StubProvider
from applyforge.schemas import CandidateProfile, Question
from applyforge.services.answer_generator import AnswerGenerator, direct_value, profile_facts, rank_facts

JOB = {"title": "Platform Engineer", "company": "Contoso", "description": "We use Python, Kubernetes and Go."}


class ScriptedLLM:
    name = "scripted"

    def __init__(self, answer="", used=None, needs_user_input=False, fail=False):
        self.out = {"answer": answer, "used_fact_ids": used or [], "needs_user_input": needs_user_input}
        self.fail = fail
        self.calls = []

    async def complete_json(self, system, user, schema, timeout):
        self.calls.append(json.loads(user))
        if self.fail:
            raise LLMError("timeout")
        return self.out


def q(label, maxlength=None):
    return Question(field_id="q1", label=label, maxlength=maxlength)


async def test_stub_answer_is_grounded(profile):
    gen = AnswerGenerator(StubProvider())
    out = await gen.answer(q("Why do you want to work at Contoso?"), profile, JOB)
    assert "Northwind Labs" in out.text and "Contoso" in out.text
    assert out.needs_review and out.confidence == pytest.approx(0.7)
    assert "profile.current_company" in out.grounding


async def test_direct_profile_answer(profile):
    out = await AnswerGenerator(ScriptedLLM()).answer(q("Current company"), profile)
    assert out.text == "Northwind Labs" and not out.needs_review and out.confidence == pytest.approx(0.9)
    assert out.grounding == ["profile.current_company"]


@pytest.mark.parametrize(
    "label",
    [
        "What is your gender?",
        "Are you legally authorized to work in India?",
        "Do you require visa sponsorship?",
        "Do you have a disability?",
        "I hereby declare the above is true",
        "Enter your PAN number",
    ],
)
async def test_sensitive_and_secret_questions_never_answered(profile, label):
    llm = ScriptedLLM("Yes")
    state = await AnswerGenerator(llm).run(q(label), profile, JOB)
    assert state["text"] == "" and state["needs_review"] and state["path"][-1] == "refuse"
    assert llm.calls == []


async def test_structured_field_refused(profile):
    state = await AnswerGenerator(ScriptedLLM("x")).run(q("Email address"), profile)
    assert state["text"] == "" and "structured" in state["reason"]


@pytest.mark.parametrize(
    ("answer", "issue"),
    [
        ("I worked at Google for years.", "names"),
        ("I have 9 years of experience in backend work.", "numbers"),
        ("I hold a PhD in physics.", "degree"),
        ("I am fluent in Kubernetes and Go.", "skills"),
        ("I led a team of engineers at Northwind Labs.", "leadership"),
    ],
)
async def test_guard_blocks_unsupported_claims(profile, answer, issue):
    llm = ScriptedLLM(answer, used=["profile.summary"])
    state = await AnswerGenerator(llm).run(q("Tell us about yourself"), profile, JOB)
    assert state["text"] == ""
    assert state["needs_review"] and state["confidence"] == 0.0
    assert "blocked" in state["reason"]


async def test_guard_accepts_supported_claims_and_truncates(profile):
    answer = "I am a Backend Engineer at Northwind Labs. I work with Python, FastAPI and PostgreSQL every day."
    llm = ScriptedLLM(answer, used=["profile.current_title", "profile.skills", "bogus"])
    out = await AnswerGenerator(llm).answer(q("Tell us about yourself", maxlength=50), profile, JOB)
    assert out.text == "I am a Backend Engineer at Northwind Labs."
    assert len(out.text) <= 50
    assert out.grounding == ["profile.current_title", "profile.skills"]


async def test_llm_needs_user_input_gives_empty(profile):
    out = await AnswerGenerator(ScriptedLLM("ignored", needs_user_input=True)).answer(q("Why us?"), profile, JOB)
    assert out.text == "" and out.needs_review


async def test_llm_failure_falls_back_to_rules(profile):
    out = await AnswerGenerator(ScriptedLLM(fail=True)).answer(q("Tell us about yourself"), profile, JOB)
    assert out.text and out.needs_review and out.confidence == pytest.approx(0.4)


async def test_llm_ungrounded_answer_has_low_confidence(profile):
    out = await AnswerGenerator(ScriptedLLM("I enjoy building backend services.")).answer(q("What motivates you?"), profile, JOB)
    assert out.text and out.confidence == pytest.approx(0.45) and out.needs_review


async def test_contact_details_scrubbed_before_llm_and_from_output(profile):
    job = {**JOB, "description": "Mail hr@contoso.example or call +91 98765 43210"}
    llm = ScriptedLLM("Reach me at asha@example.com. I am a Backend Engineer.", used=["profile.current_title"])
    out = await AnswerGenerator(llm).answer(q("Anything else?"), profile, job)
    assert "@" not in json.dumps(llm.calls[0]["job"]) and "98765" not in json.dumps(llm.calls[0])
    assert "asha@example.com" not in out.text


async def test_empty_profile_refuses():
    state = await AnswerGenerator(ScriptedLLM("x")).run(q("Tell us about yourself"), CandidateProfile())
    assert state["text"] == "" and state["path"][-1] == "refuse"


def test_profile_facts_and_direct_values(profile):
    ids = [f["id"] for f in profile_facts(profile)]
    assert "profile.skills" in ids and "profile.education.0" in ids and "profile.location" in ids
    assert direct_value("graduation_year", profile) == ("2021", "profile.education.0")
    assert direct_value("total_experience_years", profile)[0] == "4"
    assert direct_value("why_company", profile) is None
    assert direct_value("current_company", CandidateProfile()) is None


def test_rank_facts_prefers_overlap(profile):
    ranked = rank_facts("Which skills do you have with Python?", profile_facts(profile))
    assert ranked[0]["id"] == "profile.skills"


def test_guard_helpers():
    assert (
        scrub_contact("mail a@b.co or https://x.io or +91 98765 43210, years 2019-2022")
        == "mail [removed] or [removed] or [removed], years 2019-2022"
    )
    assert truncate("One two three four five", 9) == "One two"
    assert truncate("short", None) == "short"
    assert truncate("abcdefghijkl", 5) == "abcde"
    assert unsupported_names("I like Contoso and Fabrikam.", "contoso") == ["Fabrikam"]
    assert check_answer("I know Python.", ["Skills: Python"], "q") == []
    assert check_answer("I know Rust.", ["Skills: Python"], "q", profile_skills=["Python"])
