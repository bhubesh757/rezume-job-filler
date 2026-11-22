"""LLM providers behind one tiny interface: complete_json(system, user, temperature) -> dict | None.

AI_PROVIDER=gemini (default) uses langchain-google-genai with GEMINI_API_KEY and AI_MODEL (default
"gemini-flash-lite-latest"); openai is optional (needs `langchain-openai` installed and OPENAI_API_KEY); mock is
deterministic and offline. The LLM is never required: the graphs answer from facts directly when they can, and mock
mode produces extractive, fact-only drafts.

Nothing here logs prompts, page text or profile content. Error messages are composed here and never include
request text or provider bodies.
"""
from __future__ import annotations

import json
import os
import re
from typing import Protocol

DEFAULT_GEMINI_MODEL = "gemini-flash-lite-latest"
DEFAULT_OPENAI_MODEL = "gpt-4o-mini"


class ProviderError(Exception):
    """User-safe provider failure (no request text inside)."""


class LLM(Protocol):
    name: str

    def complete_json(self, system: str, user: str, temperature: float, timeout_s: float) -> dict | None: ...


def provider_name() -> str:
    return (os.environ.get("AI_PROVIDER") or "gemini").strip().lower()


def model_name() -> str:
    provider = provider_name()
    if provider == "mock":
        return "mock"
    if provider == "openai":
        return (os.environ.get("AI_MODEL") or "").strip() or DEFAULT_OPENAI_MODEL
    return re.sub(r"^models/", "", (os.environ.get("AI_MODEL") or "").strip() or DEFAULT_GEMINI_MODEL)


def provider_ready() -> bool:
    provider = provider_name()
    if provider == "mock":
        return True
    if provider == "openai":
        return bool(os.environ.get("OPENAI_API_KEY"))
    return provider == "gemini" and bool(os.environ.get("GEMINI_API_KEY"))


def _parse_json(text: str) -> dict | None:
    text = text.strip()
    text = re.sub(r"^```(?:json)?\s*|\s*```$", "", text)
    try:
        value = json.loads(text)
    except (ValueError, TypeError):
        return None
    return value if isinstance(value, dict) else None


def _content_text(message) -> str:
    content = getattr(message, "content", "")
    if isinstance(content, list):
        return "".join(part.get("text", "") if isinstance(part, dict) else str(part) for part in content)
    return str(content)


class MockLLM:
    """Deterministic and offline. Drafts are extractive: they restate the highest-ranked supplied facts verbatim."""

    name = "mock"

    def complete_json(self, system: str, user: str, temperature: float = 0, timeout_s: float = 0) -> dict | None:
        payload = json.loads(user)
        facts = payload.get("applicantFacts") or []
        if "question" in payload:
            if not facts:
                return {"answer": "", "usedFactIds": [], "needsUserInput": True}
            chosen = facts[:2]
            sentences = [re.sub(r"^[A-Za-z ]{2,20}:\s*", "", f["text"]).rstrip(".") + "." for f in chosen]
            return {"answer": " ".join(sentences), "usedFactIds": [f["id"] for f in chosen], "needsUserInput": False}
        return {"suggestions": []}


class GeminiLLM:
    name = "gemini"

    def __init__(self, api_key: str, model: str):
        if not api_key:
            raise ProviderError("Gemini is selected but GEMINI_API_KEY is not configured on the AI service.")
        self.api_key, self.model = api_key, model

    def complete_json(self, system: str, user: str, temperature: float, timeout_s: float) -> dict | None:
        from langchain_core.messages import HumanMessage, SystemMessage
        from langchain_google_genai import ChatGoogleGenerativeAI

        chat = ChatGoogleGenerativeAI(model=self.model, google_api_key=self.api_key, temperature=temperature,
                                      timeout=timeout_s, max_retries=1, response_mime_type="application/json")
        try:
            message = chat.invoke([SystemMessage(content=system), HumanMessage(content=user)])
        except Exception as error:  # noqa: BLE001 - provider errors are mapped to a safe message
            status = getattr(error, "code", None) or getattr(error, "status_code", None)
            hint = " Rate limit or quota reached; try again later." if status == 429 or "429" in type(error).__name__ else ""
            raise ProviderError(f"The Gemini request failed.{hint}") from None
        return _parse_json(_content_text(message))


class OpenAILLM:
    name = "openai"

    def __init__(self, api_key: str, model: str):
        if not api_key:
            raise ProviderError("OpenAI is selected but OPENAI_API_KEY is not configured on the AI service.")
        self.api_key, self.model = api_key, model

    def complete_json(self, system: str, user: str, temperature: float, timeout_s: float) -> dict | None:
        try:
            from langchain_openai import ChatOpenAI  # optional dependency
        except ImportError:
            raise ProviderError("AI_PROVIDER=openai needs the optional langchain-openai package on the AI service.") from None
        from langchain_core.messages import HumanMessage, SystemMessage

        chat = ChatOpenAI(model=self.model, api_key=self.api_key, temperature=temperature, timeout=timeout_s, max_retries=1,
                          model_kwargs={"response_format": {"type": "json_object"}})
        try:
            message = chat.invoke([SystemMessage(content=system), HumanMessage(content=user)])
        except Exception:  # noqa: BLE001
            raise ProviderError("The OpenAI request failed.") from None
        return _parse_json(_content_text(message))


def create_llm() -> LLM:
    provider = provider_name()
    if provider == "mock":
        return MockLLM()
    if provider == "gemini":
        return GeminiLLM(os.environ.get("GEMINI_API_KEY", ""), model_name())
    if provider == "openai":
        return OpenAILLM(os.environ.get("OPENAI_API_KEY", ""), model_name())
    raise ProviderError("Unsupported AI_PROVIDER. Choose mock, openai, or gemini.")
