"""LLM providers behind one interface: complete_json(system, user, schema, timeout) -> dict.

StubProvider is deterministic and offline (tests, dev). Gemini / OpenAI / Azure OpenAI talk REST via httpx.
Keys come from env or the user's encrypted store and are never logged; error messages never contain request text
or provider bodies. Every failure raises LLMError so callers can fall back to rules + needs_review.
"""

from __future__ import annotations

import json
import logging
import re
from typing import Any, Protocol

import httpx

logger = logging.getLogger("applyforge.llm")


class LLMError(Exception):
    """Provider unavailable, timed out, refused or returned unusable output (message is user-safe)."""


class LLMProvider(Protocol):
    name: str

    async def complete_json(self, system: str, user: str, schema: dict[str, Any], timeout: float) -> dict[str, Any]: ...


def parse_json_object(text: str) -> dict[str, Any]:
    cleaned = re.sub(r"^\s*```(?:json)?\s*|\s*```\s*$", "", text or "")
    try:
        value = json.loads(cleaned)
    except (TypeError, ValueError):
        raise LLMError("provider returned non-JSON output") from None
    if not isinstance(value, dict):
        raise LLMError("provider returned JSON that is not an object")
    return value


# ---------- stub ----------


class StubProvider:
    """Deterministic, grounded, offline.

    schema title "field_classification": guesses a key by word overlap between the label and the allowed key names.
    schema title "answer_draft": templated answer built only from the supplied facts.
    """

    name = "stub"

    def __init__(self, fail: bool = False):
        self.fail = fail
        self.calls = 0

    async def complete_json(self, system: str, user: str, schema: dict[str, Any], timeout: float) -> dict[str, Any]:
        self.calls += 1
        if self.fail:
            raise LLMError("stub provider configured to fail")
        payload = json.loads(user)
        title = schema.get("title")
        if title == "field_classification":
            return {"fields": [self._classify(f, payload.get("allowed_keys", [])) for f in payload.get("fields", [])]}
        if title == "answer_draft":
            return self._draft(payload)
        raise LLMError("stub provider: unknown schema")

    @staticmethod
    def _classify(field: dict[str, Any], allowed: list[str]) -> dict[str, Any]:
        words = set(re.findall(r"[a-z]+", f"{field.get('label', '')} {field.get('name', '')}".lower()))
        best, best_score = "unknown", 0
        for key in allowed:
            parts = set(key.split("_")) - {"url", "lpa", "days", "years", "text", "file"}
            score = len(parts & words)
            if score > best_score:
                best, best_score = key, score
        return {"field_id": field.get("field_id"), "key": best, "confidence": 0.6 if best_score else 0.0}

    @staticmethod
    def _draft(payload: dict[str, Any]) -> dict[str, Any]:
        facts = {f["id"]: f["text"] for f in payload.get("facts", [])}
        question = str(payload.get("question", "")).lower()
        job = payload.get("job") or {}
        if not facts:
            return {"answer": "", "used_fact_ids": [], "needs_user_input": True}
        used: list[str] = []
        parts: list[str] = []

        def take(fid: str, sentence: str) -> None:
            if fid in facts:
                used.append(fid)
                parts.append(sentence.format(v=_value(facts[fid])))

        take("profile.current_title", "I currently work as {v}")
        take("profile.current_company", "at {v}")
        if parts:
            parts = [" ".join(parts) + "."]
        take("profile.skills", "My core skills include {v}.")
        if ("why" in question or "interest" in question) and job.get("company"):
            parts.append(f"The {job.get('title') or 'role'} at {job['company']} is a strong match for that background.")
        elif "summary" in facts or "profile.summary" in facts:
            take("profile.summary", "{v}")
        if not parts:
            first = next(iter(facts))
            take(first, "{v}")
        return {"answer": " ".join(parts), "used_fact_ids": used, "needs_user_input": False}


def _value(fact_text: str) -> str:
    return re.sub(r"^[A-Za-z ]{2,30}:\s*", "", fact_text).rstrip(".")


# ---------- REST providers ----------


class _HTTPProvider:
    name = "http"

    def __init__(self, api_key: str, model: str, transport: httpx.AsyncBaseTransport | None = None):
        if not api_key:
            raise LLMError(f"{self.name} is selected but no API key is configured")
        self._api_key = api_key
        self.model = model
        self._transport = transport

    def __repr__(self) -> str:  # never expose the key
        return f"<{type(self).__name__} model={self.model}>"

    async def _post(self, url: str, headers: dict[str, str], body: dict[str, Any], timeout: float) -> dict[str, Any]:
        try:
            async with httpx.AsyncClient(timeout=timeout, transport=self._transport) as client:
                response = await client.post(url, headers=headers, json=body)
        except httpx.TimeoutException:
            raise LLMError(f"{self.name} request timed out") from None
        except httpx.HTTPError:
            raise LLMError(f"{self.name} request failed") from None
        if response.status_code == 429:
            raise LLMError(f"{self.name} rate limit or quota reached")
        if response.status_code >= 400:
            raise LLMError(f"{self.name} returned HTTP {response.status_code}")
        try:
            return response.json()
        except ValueError:
            raise LLMError(f"{self.name} returned a non-JSON body") from None


class GeminiProvider(_HTTPProvider):
    name = "gemini"
    BASE = "https://generativelanguage.googleapis.com/v1beta/models"

    async def complete_json(self, system: str, user: str, schema: dict[str, Any], timeout: float) -> dict[str, Any]:
        body = {
            "systemInstruction": {"parts": [{"text": system}]},
            "contents": [{"role": "user", "parts": [{"text": user}]}],
            "generationConfig": {"temperature": 0.2, "responseMimeType": "application/json"},
        }
        data = await self._post(
            f"{self.BASE}/{self.model}:generateContent",
            {"x-goog-api-key": self._api_key, "content-type": "application/json"},
            body,
            timeout,
        )
        try:
            parts = data["candidates"][0]["content"]["parts"]
            text = "".join(p.get("text", "") for p in parts)
        except (KeyError, IndexError, TypeError):
            raise LLMError("gemini returned no candidate") from None
        return parse_json_object(text)


class _ChatCompletionsProvider(_HTTPProvider):
    def _body(self, system: str, user: str) -> dict[str, Any]:
        return {
            "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}],
            "temperature": 0.2,
            "response_format": {"type": "json_object"},
        }

    @staticmethod
    def _text(data: dict[str, Any], name: str) -> str:
        try:
            return data["choices"][0]["message"]["content"] or ""
        except (KeyError, IndexError, TypeError):
            raise LLMError(f"{name} returned no choice") from None


class OpenAIProvider(_ChatCompletionsProvider):
    name = "openai"
    URL = "https://api.openai.com/v1/chat/completions"

    async def complete_json(self, system: str, user: str, schema: dict[str, Any], timeout: float) -> dict[str, Any]:
        body = {"model": self.model, **self._body(system, user)}
        data = await self._post(self.URL, {"authorization": f"Bearer {self._api_key}"}, body, timeout)
        return parse_json_object(self._text(data, self.name))


class AzureOpenAIProvider(_ChatCompletionsProvider):
    name = "azure"

    def __init__(
        self,
        api_key: str,
        endpoint: str,
        deployment: str,
        api_version: str = "2024-06-01",
        transport: httpx.AsyncBaseTransport | None = None,
    ):
        super().__init__(api_key, deployment, transport)
        if not endpoint or not deployment:
            raise LLMError("azure is selected but AZURE_OPENAI_ENDPOINT / AZURE_OPENAI_DEPLOYMENT are missing")
        self.endpoint = endpoint.rstrip("/")
        self.api_version = api_version

    async def complete_json(self, system: str, user: str, schema: dict[str, Any], timeout: float) -> dict[str, Any]:
        url = f"{self.endpoint}/openai/deployments/{self.model}/chat/completions?api-version={self.api_version}"
        data = await self._post(url, {"api-key": self._api_key}, self._body(system, user), timeout)
        return parse_json_object(self._text(data, self.name))


class UnavailableProvider:
    """Stands in when the configured provider cannot be built (e.g. no key); every call raises LLMError."""

    def __init__(self, name: str, reason: str):
        self.name = name
        self.reason = reason

    async def complete_json(self, system: str, user: str, schema: dict[str, Any], timeout: float) -> dict[str, Any]:
        raise LLMError(self.reason)


def build_provider(settings: Any, api_key: str | None = None, transport: httpx.AsyncBaseTransport | None = None) -> LLMProvider:
    """Provider for settings.llm_provider; api_key (user's own, decrypted) wins over the env key."""
    provider = settings.llm_provider

    def env(secret: Any) -> str:
        return secret.get_secret_value() if secret else ""

    try:
        if provider == "stub":
            return StubProvider()
        if provider == "gemini":
            return GeminiProvider(api_key or env(settings.gemini_api_key), settings.gemini_model, transport)
        if provider == "openai":
            return OpenAIProvider(api_key or env(settings.openai_api_key), settings.openai_model, transport)
        if provider == "azure":
            return AzureOpenAIProvider(
                api_key or env(settings.azure_openai_api_key),
                settings.azure_openai_endpoint or "",
                settings.azure_openai_deployment or "",
                settings.azure_openai_api_version,
                transport,
            )
    except LLMError as error:
        logger.warning("llm provider unavailable", extra={"provider": provider})
        return UnavailableProvider(provider, str(error))
    return UnavailableProvider(str(provider), "unsupported LLM_PROVIDER")
