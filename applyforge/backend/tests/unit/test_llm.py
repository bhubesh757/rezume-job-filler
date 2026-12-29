import json

import httpx
import pytest

from applyforge.ai.llm import (
    AzureOpenAIProvider,
    GeminiProvider,
    LLMError,
    OpenAIProvider,
    StubProvider,
    UnavailableProvider,
    build_provider,
    parse_json_object,
)
from applyforge.config import Settings

SCHEMA = {"title": "answer_draft"}


def transport(handler):
    return httpx.MockTransport(handler)


async def test_gemini_request_and_parse():
    seen = {}

    def handler(request: httpx.Request):
        seen["url"], seen["key"] = str(request.url), request.headers.get("x-goog-api-key")
        seen["body"] = json.loads(request.content)
        return httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": '```json\n{"a": 1}\n```'}]}}]})

    p = GeminiProvider("g-key-123456789", "gemini-2.0-flash", transport(handler))
    assert await p.complete_json("sys", "user", SCHEMA, 5) == {"a": 1}
    assert seen["url"].endswith("/models/gemini-2.0-flash:generateContent")
    assert "key=" not in seen["url"] and seen["key"] == "g-key-123456789"
    assert seen["body"]["generationConfig"]["responseMimeType"] == "application/json"
    assert "g-key" not in repr(p)


async def test_openai_and_azure_requests():
    def openai(request):
        assert request.headers["authorization"] == "Bearer sk-test-123456"
        assert json.loads(request.content)["response_format"] == {"type": "json_object"}
        return httpx.Response(200, json={"choices": [{"message": {"content": '{"ok": true}'}}]})

    assert await OpenAIProvider("sk-test-123456", "gpt-4o-mini", transport(openai)).complete_json("s", "u", SCHEMA, 5) == {
        "ok": True
    }

    def azure(request):
        assert request.headers["api-key"] == "az-key-123456"
        assert "/openai/deployments/dep1/chat/completions" in str(request.url)
        assert "api-version=2024-06-01" in str(request.url)
        return httpx.Response(200, json={"choices": [{"message": {"content": '{"ok": 2}'}}]})

    az = AzureOpenAIProvider("az-key-123456", "https://res.openai.azure.com/", "dep1", transport=transport(azure))
    assert await az.complete_json("s", "u", SCHEMA, 5) == {"ok": 2}


@pytest.mark.parametrize(
    ("response", "message"),
    [
        (httpx.Response(429, text="quota"), "rate limit"),
        (httpx.Response(500, text="secret body"), "HTTP 500"),
        (httpx.Response(200, text="not json"), "non-JSON body"),
        (httpx.Response(200, json={"choices": []}), "no choice"),
        (httpx.Response(200, json={"choices": [{"message": {"content": "[1, 2]"}}]}), "not an object"),
    ],
)
async def test_openai_errors_are_llm_errors(response, message):
    p = OpenAIProvider("sk-test-123456", "m", transport(lambda r: response))
    with pytest.raises(LLMError) as exc:
        await p.complete_json("s", "u", SCHEMA, 5)
    assert message in str(exc.value) and "secret body" not in str(exc.value)


async def test_timeouts_and_connection_errors():
    def timeout(request):
        raise httpx.ReadTimeout("slow", request=request)

    def broken(request):
        raise httpx.ConnectError("refused", request=request)

    with pytest.raises(LLMError, match="timed out"):
        await GeminiProvider("k" * 12, "m", transport(timeout)).complete_json("s", "u", SCHEMA, 1)
    with pytest.raises(LLMError, match="failed"):
        await GeminiProvider("k" * 12, "m", transport(broken)).complete_json("s", "u", SCHEMA, 1)
    with pytest.raises(LLMError, match="no candidate"):
        await GeminiProvider("k" * 12, "m", transport(lambda r: httpx.Response(200, json={}))).complete_json("s", "u", SCHEMA, 1)


def test_missing_key_or_endpoint():
    with pytest.raises(LLMError):
        OpenAIProvider("", "m")
    with pytest.raises(LLMError):
        AzureOpenAIProvider("k" * 10, "", "")


async def test_build_provider_variants():
    base = dict(app_env="test", jwt_secret="x" * 40, _env_file=None)
    assert isinstance(build_provider(Settings(llm_provider="stub", **base)), StubProvider)
    gem = build_provider(Settings(llm_provider="gemini", gemini_api_key="env-key-123", **base))
    assert isinstance(gem, GeminiProvider)
    user_key = build_provider(Settings(llm_provider="openai", **base), api_key="user-key-123")
    assert isinstance(user_key, OpenAIProvider) and user_key._api_key == "user-key-123"
    missing = build_provider(Settings(llm_provider="azure", **base))
    assert isinstance(missing, UnavailableProvider)
    with pytest.raises(LLMError):
        await missing.complete_json("s", "u", SCHEMA, 1)


async def test_stub_provider_paths():
    stub = StubProvider()
    out = await stub.complete_json(
        "s",
        json.dumps(
            {
                "allowed_keys": ["github_url", "email"],
                "fields": [{"field_id": "a", "label": "Your GitHub"}, {"field_id": "b", "label": "zzz"}],
            }
        ),
        {"title": "field_classification"},
        1,
    )
    assert out["fields"][0]["key"] == "github_url" and out["fields"][1]["key"] == "unknown"
    empty = await stub.complete_json("s", json.dumps({"question": "q", "facts": []}), SCHEMA, 1)
    assert empty["needs_user_input"] is True
    only = await stub.complete_json("s", json.dumps({"question": "q", "facts": [{"id": "x", "text": "Loc: Pune"}]}), SCHEMA, 1)
    assert only["answer"] == "Pune" and only["used_fact_ids"] == ["x"]
    with pytest.raises(LLMError):
        await stub.complete_json("s", "{}", {"title": "other"}, 1)
    with pytest.raises(LLMError):
        await StubProvider(fail=True).complete_json("s", "{}", SCHEMA, 1)


def test_parse_json_object():
    assert parse_json_object('{"a": 1}') == {"a": 1}
    with pytest.raises(LLMError):
        parse_json_object("nope")
