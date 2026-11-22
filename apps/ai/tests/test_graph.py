"""Answer-graph paths with fake LLMs (no network)."""
from agent.answer_graph import answer_question, build_answer_graph, fact_for_key, retrieve_facts
from agent.guardrails import scrub_contact
from agent.llm import MockLLM
from tests.conftest import FACTS, ExplodingLLM, ScriptedLLM


def run(model, question, llm=None, **kw):
    graph = build_answer_graph(model=model, llm_factory=lambda: llm or ExplodingLLM())
    return answer_question(question, kw.pop("facts", FACTS), graph=graph, **kw)


def test_secret_path_refuses_before_retrieval(model):
    out = run(model, "One-time passcode")
    assert out["path"] == ["classify", "refuse"] and out["refused"] and out["qclass"] == "secret"


def test_sensitive_without_saved_answer_refuses(model):
    out = run(model, "Are you legally authorized to work in this country?")
    assert out["path"] == ["classify", "saved_answer", "refuse"] and out["answer"] == ""


def test_eeo_with_saved_answer_uses_it_verbatim(model):
    out = run(model, "What is your gender?", saved_answers=[{"id": "g", "question": "Gender", "answer": "Prefer not to say"}])
    assert out["route"] == "saved" and out["answer"] == "Prefer not to say" and out["path"][-1] == "guardrail"


def test_confident_key_with_fact_answers_without_llm(model):
    out = run(model, "Current employer")
    assert out["route"] == "direct" and out["answer"] == "Northwind Studio" and out["used_fact_ids"] == ["r1"]
    assert "llm" not in out["path"]
    skills = run(model, "Technical skills")
    assert skills["answer"] == "Figma, Usability testing" and skills["used_fact_ids"] == ["s1", "s2"]


def test_open_question_goes_through_llm_and_guardrail(model):
    llm = ScriptedLLM({"answer": "I enjoy accessibility work in Figma.", "usedFactIds": ["s1", "nope"], "needsUserInput": False})
    out = run(model, "Why are you interested in accessible design?", llm=llm)
    assert out["path"] == ["classify", "retrieve", "llm", "guardrail"]
    assert out["answer"] == "I enjoy accessibility work in Figma." and out["used_fact_ids"] == ["s1"]


def test_llm_needs_user_input_gives_explanation(model):
    out = run(model, "Why are you interested in accessible design?", llm=ScriptedLLM({"answer": "", "usedFactIds": [], "needsUserInput": True}))
    assert out["answer"] == "" and "answer it yourself" in out["warnings"][0]


def test_low_overlap_question_still_reaches_llm_with_ranked_facts(model):
    llm = ScriptedLLM({"answer": "", "usedFactIds": [], "needsUserInput": True})
    out = run(model, "Why are you a good fit?", llm=llm)
    assert out["path"] == ["classify", "retrieve", "llm", "guardrail"] and len(out["retrieved"]) == len(FACTS)


def test_no_facts_refuses_without_llm(model):
    out = run(model, "Why are you a good fit?", facts=[])
    assert out["path"] == ["classify", "retrieve", "refuse"] and out["answer"] == ""


def test_mock_llm_is_extractive(model):
    out = run(model, "Tell us about your accessibility audit", llm=MockLLM())
    assert "Led accessibility audit across 12 product screens" in out["answer"] and "b1" in out["used_fact_ids"]


def test_retrieval_ranks_relevant_fact_first():
    ranked = retrieve_facts("accessibility audit", FACTS)
    assert ranked[0]["id"] == "b1"


def test_fact_for_key_parses_extension_fact_format():
    assert fact_for_key("currentTitle", FACTS) == ("Product Designer", ["r1"])
    assert fact_for_key("email", FACTS) is None


def test_scrub_contact_matches_node():
    out = scrub_contact("Mail a@b.co, see https://x.dev/me or call +1 555 010 1234. Worked 2019-01 - 2023-05.")
    assert "a@b.co" not in out and "x.dev" not in out and "555 010" not in out and "2019-01 - 2023-05" in out
