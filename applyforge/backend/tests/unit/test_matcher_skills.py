from applyforge.services.matcher import Matcher
from applyforge.services.skills_vocab import extract_skills, normalize_skill, skill_set


def test_match_overlap_and_score():
    out = Matcher().match(["python", "FastAPI", "k8s"], "We need Python, Kubernetes, Kafka and FastAPI.")
    assert out.matched == ["Python", "Kubernetes", "FastAPI"]
    assert out.missing == ["Kafka"]
    assert out.score == 75


def test_match_no_required_skills():
    assert Matcher().match(["Python"], "We value kindness.").score == 0


def test_custom_profile_skill_counted_when_in_jd():
    out = Matcher().match(["Temporal"], "Experience with Temporal workflows")
    assert out.matched == ["Temporal"] and out.score == 100


def test_skill_extraction_is_careful_with_short_words():
    assert extract_skills("Ready to go to market; we rest on weekends") == []
    assert extract_skills("Go, R and REST APIs") == ["Go", "R", "REST APIs"]
    assert extract_skills("node.js and Node.js") == ["Node.js"]


def test_normalize_and_set():
    assert normalize_skill(" k8s ") == "Kubernetes"
    assert normalize_skill("Temporal") == "Temporal"
    assert skill_set(["Postgres", "postgresql", ""]) == {"postgresql"}
