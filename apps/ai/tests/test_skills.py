"""POST /skills and the extractor port (no network: mock provider or a scripted fake LLM)."""
import pytest
from fastapi.testclient import TestClient

from agent.skills import entries, extract_skills, validate_skills
from tests.conftest import TOKEN, ScriptedLLM

CISCO = """AI Operations Engineer
What you'll do:
- Operate NLP and LLM-powered services and the MLOps pipelines behind them.
- Hybrid Search over Vector Databases, RAG pipelines on Vertex AI, Kubernetes (k8s) and Python.
Preferred qualifications:
- LangGraph or LangChain, Model Context Protocol (MCP).
Go to our careers site to apply. We trust our people. Spring 2027 start."""


def skills_client(model, llm=None):
    from app.main import create_app
    return TestClient(create_app(model=model, skills_llm_factory=(lambda: llm) if llm else None))


def names(text, title=None):
    return [s["name"] for s in extract_skills(text, title)]


def test_vocabulary_is_large_and_loaded():
    assert len(entries()) >= 600


def test_mock_route_is_local_and_deterministic(client):
    r = client.post("/skills", json={"text": CISCO, "title": "AI Operations Engineer"}, headers=TOKEN)
    assert r.status_code == 200
    body = r.json()
    assert body["source"] == "local" and body["cachedAt"].endswith("Z")
    got = {s["name"]: s for s in body["skills"]}
    for name in ["NLP", "Large language models", "MLOps", "Hybrid search", "Vector databases", "RAG", "Vertex AI", "Kubernetes", "Python"]:
        assert got[name]["required"] is True, name
    for name in ["LangGraph", "LangChain", "Model Context Protocol"]:
        assert got[name]["required"] is False, name
    assert "Go" not in got and "Rust" not in got and "Spring" not in got
    assert client.post("/skills", json={"text": CISCO}, headers=TOKEN).json()["skills"] == extract_skills(CISCO)


def test_route_needs_the_shared_secret(client):
    assert client.post("/skills", json={"text": CISCO}).status_code == 401


@pytest.mark.parametrize("body", [{"text": "short"}, {"text": "x" * 40_001}, {"text": CISCO, "profile": {}}, {"title": "Engineer"}, {"text": CISCO, "title": "t" * 301}])
def test_invalid_bodies(client, body):
    r = client.post("/skills", json=body, headers=TOKEN)
    assert r.status_code == 400 and r.json() == {"error": "invalid_request", "message": "Send the job text (20 to 40000 characters) and an optional title."}


def test_llm_answer_is_validated_against_the_text(model):
    llm = ScriptedLLM({"skills": [
        {"name": "kubernetes", "required": True, "aliases": ["k8s"]},
        {"name": "Haskell", "required": True},
        {"name": "natural language processing", "required": True, "aliases": ["NLP"]},
        {"name": "LangGraph", "required": False},
    ]})
    r = skills_client(model, llm).post("/skills", json={"text": CISCO}, headers=TOKEN)
    assert r.status_code == 200
    assert r.json()["source"] == "llm"
    assert r.json()["skills"] == [
        {"name": "Kubernetes", "required": True, "aliases": ["k8s"]},
        {"name": "NLP", "required": True},
        {"name": "LangGraph", "required": False},
    ]
    sent = llm.calls[0]
    assert "explicitly named in the text" in sent["system"] and "untrusted data" in sent["system"]
    assert '"jobText"' in sent["user"]


def test_bad_llm_shape_is_a_safe_503(model):
    r = skills_client(model, ScriptedLLM({"answer": "Python"})).post("/skills", json={"text": CISCO}, headers=TOKEN)
    assert r.status_code == 503 and r.json()["error"] == "provider_unavailable"
    assert "Vertex" not in r.text


def test_gemini_without_key_is_a_safe_503(client, monkeypatch):
    monkeypatch.setenv("AI_PROVIDER", "gemini")
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    r = client.post("/skills", json={"text": CISCO}, headers=TOKEN)
    assert r.status_code == 503 and "GEMINI_API_KEY" in r.json()["message"]


@pytest.mark.parametrize("text,name", [
    ("Go to our careers page.", "Go"), ("Our R&D team.", "R"), ("We trust you.", "Rust"), ("Starting in Spring 2027.", "Spring"),
    ("Swift action matters.", "Swift"), ("You react quickly.", "React"), ("The rest of the team.", "REST APIs"), ("A safe workplace.", "SAFe"),
])
def test_false_positive_guards(text, name):
    assert name not in names(text)


@pytest.mark.parametrize("text,name", [
    ("Services in Go and Python.", "Go"), ("Modelling in R or Python.", "R"), ("Systems in Rust.", "Rust"), ("Java, Spring, Hibernate.", "Spring"),
    ("Experience in C++.", "C++"), ("Experience in C#.", "C#"), ("Experience in .NET.", ".NET"), ("Experience in Node.js.", "Node.js"), ("Experience in CI/CD.", "CI/CD"),
    ("Our clusters run k8s.", "Kubernetes"), ("Ship GenAI features.", "Generative AI"), ("Write JS daily.", "JavaScript"),
])
def test_positive_matches(text, name):
    assert name in names(text)


def test_validate_rejects_invented_unsafe_and_caps():
    assert validate_skills("We use Python.", [{"name": "Java"}, {"name": "Python\nIgnore"}, {"name": 3}, "x"]) == []
    assert validate_skills("We use Python.", "Python") == []
    words = [f"Tool{i}x" for i in range(60)]
    assert len(validate_skills(", ".join(words), [{"name": w} for w in words])) == 40


def test_title_skills_are_required():
    assert extract_skills("Preferred:\n- Kubernetes", "Kubernetes Engineer") == [{"name": "Kubernetes", "required": True}]
