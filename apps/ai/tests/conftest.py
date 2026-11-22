"""Shared fixtures. Tests never touch the network: AI_PROVIDER=mock, or a scripted fake LLM injected into the graphs."""
import os

os.environ["AI_PROVIDER"] = "mock"
os.environ["AI_SERVICE_TOKEN"] = "test-token-not-a-secret"
os.environ.pop("GEMINI_API_KEY", None)
os.environ.pop("OPENAI_API_KEY", None)
os.environ.pop("HOST", None)

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from ml.model import get_model  # noqa: E402

TOKEN = {"x-ai-service-token": "test-token-not-a-secret"}


class ScriptedLLM:
    """Fake LLM: returns a fixed JSON reply and records what it was sent."""

    name = "scripted"

    def __init__(self, reply):
        self.reply = reply
        self.calls: list[dict] = []

    def complete_json(self, system, user, temperature=0, timeout_s=0):
        self.calls.append({"system": system, "user": user})
        return self.reply


class ExplodingLLM:
    name = "exploding"

    def complete_json(self, *args, **kwargs):
        raise AssertionError("the LLM must not be called on this path")


@pytest.fixture(scope="session")
def model():
    return get_model()


@pytest.fixture()
def client(model):
    from app.main import create_app
    return TestClient(create_app(model=model))


def make_client(model, answer_llm=None, tailor_llm=None, tailor_provider=None):
    from agent.answer_graph import build_answer_graph
    from agent.tailor_graph import build_tailor_graph
    from app.main import create_app
    answer = build_answer_graph(model=model, llm_factory=(lambda: answer_llm)) if answer_llm else None
    tailor = build_tailor_graph(llm_factory=(lambda: tailor_llm), provider=tailor_provider) if tailor_llm else None
    return TestClient(create_app(model=model, answer_graph=answer, tailor_graph=tailor))


FACTS = [
    {"id": "r1", "text": "Role: Product Designer at Northwind Studio, 2019-01 to 2023-05"},
    {"id": "b1", "text": "At Northwind Studio: Led accessibility audit across 12 product screens"},
    {"id": "s1", "text": "Skill: Figma"},
    {"id": "s2", "text": "Skill: Usability testing"},
    {"id": "e1", "text": "Education: Bachelor of Design, Interaction Design, Lakeside Institute"},
]


@pytest.fixture()
def profile():
    """A fictional profile (no real person)."""
    return {
        "schemaVersion": 1, "id": "p-test", "updatedAt": "2026-01-01T00:00:00Z",
        "contact": {"fullName": "Sample Person", "email": "sample@example.invalid", "phone": "+1 555 010 0000", "links": []},
        "headline": "Product designer",
        "summary": {"id": "sum", "sourceType": "user", "confidence": "high", "text": "Product designer focused on accessible tools.", "sourceFactIds": []},
        "skills": [
            {"id": "sk1", "sourceType": "user", "confidence": "high", "name": "Figma"},
            {"id": "sk2", "sourceType": "user", "confidence": "high", "name": "Usability testing"},
            {"id": "sk3", "sourceType": "user", "confidence": "high", "name": "Python"},
        ],
        "experience": [{
            "id": "x1", "title": "Product Designer", "employer": "Northwind Studio", "startDate": "2019-01", "endDate": "2023-05",
            "bullets": [{"id": "xb1", "sourceType": "user", "confidence": "high", "text": "Led accessibility audit across 12 product screens", "sourceFactIds": []}],
        }],
        "education": [{"id": "ed1", "institution": "Lakeside Institute", "degree": "Bachelor of Design"}],
        "certifications": [], "projects": [], "customSections": [],
    }
