"""API integration tests: httpx ASGITransport, sqlite (aiosqlite) and fakeredis."""

import io

import docx
import httpx
import pytest
from sqlalchemy import select

from applyforge.ai.llm import StubProvider, build_provider
from applyforge.cache import InMemoryCache, RedisCache
from applyforge.main import create_app
from applyforge.models import ApiKey, AuditLog
from tests.conftest import register_and_login
from tests.unit.test_cache import BrokenRedis

JOB = {
    "url": "https://boards.greenhouse.io/contoso/jobs/42?gh_src=li&utm_source=x",
    "title": "Platform Engineer",
    "company": "Contoso",
    "location": "Bengaluru",
    "description": "Python, Kubernetes, Kafka and FastAPI.",
    "platform": "generic",
}


@pytest.fixture
async def seeded(client, auth, profile):
    r = await client.put("/v1/profile", json=profile.model_dump(mode="json"), headers=auth)
    assert r.status_code == 200
    return auth


# ---------- health ----------


async def test_health_ready_metrics(client):
    r = await client.get("/healthz")
    assert r.status_code == 200 and r.json()["status"] == "ok" and r.headers["x-request-id"]
    r = await client.get("/readyz")
    assert r.status_code == 200 and r.json()["checks"] == {"database": "ok", "cache": "ok", "cache_backend": "redis"}
    r = await client.get("/metrics")
    assert r.status_code == 200 and "applyforge_http_requests_total" in r.text


async def test_request_id_is_echoed_when_safe(client):
    assert (await client.get("/healthz", headers={"X-Request-ID": "abc-123"})).headers["x-request-id"] == "abc-123"
    assert (await client.get("/healthz", headers={"X-Request-ID": "bad id\n"})).headers["x-request-id"] != "bad id\n"


# ---------- auth ----------


async def test_auth_flow(client):
    r = await client.post("/v1/auth/register", json={"email": "Ravi@Example.com", "password": "pass-word-123"})
    assert r.status_code == 201 and r.json()["user_id"]
    dup = await client.post("/v1/auth/register", json={"email": "ravi@example.com", "password": "pass-word-123"})
    assert dup.status_code == 409
    tok = await client.post("/v1/auth/token", json={"email": "ravi@example.com", "password": "pass-word-123"})
    body = tok.json()
    assert tok.status_code == 200 and body["token_type"] == "bearer" and body["expires_in"] == 3600
    bad = await client.post("/v1/auth/token", json={"email": "ravi@example.com", "password": "wrong-pass-1"})
    assert bad.status_code == 401
    nouser = await client.post("/v1/auth/token", json={"email": "ghost@example.com", "password": "wrong-pass-1"})
    assert nouser.status_code == 401


@pytest.mark.parametrize(
    "payload",
    [
        {"email": "x", "password": "long-enough-1"},
        {"email": "a@b.co", "password": "s"},
        {"email": "a@b.co", "password": "long-enough-1", "extra": 1},
    ],
)
async def test_register_validation(client, payload):
    assert (await client.post("/v1/auth/register", json=payload)).status_code == 422


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("GET", "/v1/profile"),
        ("PUT", "/v1/profile"),
        ("POST", "/v1/jobs"),
        ("POST", "/v1/forms/map"),
        ("POST", "/v1/answers"),
        ("POST", "/v1/validate"),
        ("GET", "/v1/applications"),
        ("POST", "/v1/resumes"),
        ("PUT", "/v1/settings/llm-key"),
    ],
)
async def test_401_without_token(client, method, path):
    r = await client.request(method, path, json={})
    assert r.status_code == 401 and r.headers["www-authenticate"] == "Bearer"


async def test_401_with_bad_or_foreign_token(client):
    assert (await client.get("/v1/profile", headers={"Authorization": "Bearer nope"})).status_code == 401
    from applyforge.security import create_access_token

    ghost = create_access_token("no-such-user", "test-secret-" + "x" * 40, 60)
    assert (await client.get("/v1/profile", headers={"Authorization": f"Bearer {ghost}"})).status_code == 401


# ---------- profile ----------


async def test_profile_crud(client, auth, profile):
    empty = await client.get("/v1/profile", headers=auth)
    assert empty.status_code == 200 and empty.json()["full_name"] == ""
    put = await client.put("/v1/profile", json=profile.model_dump(mode="json"), headers=auth)
    assert put.status_code == 200 and put.json()["current_company"] == "Northwind Labs"
    got = (await client.get("/v1/profile", headers=auth)).json()
    assert got["explicit_answers"] == {"work_authorization": "Yes", "requires_sponsorship": "No"}
    bad = await client.put("/v1/profile", json={"explicit_answers": {"email": "x"}}, headers=auth)
    assert bad.status_code == 422


async def test_profiles_are_isolated(client, seeded):
    other = await register_and_login(client, "other@example.com")
    assert (await client.get("/v1/profile", headers=other)).json()["full_name"] == ""


# ---------- resumes ----------


async def test_resume_text_and_multipart(client, auth):
    r = await client.post(
        "/v1/resumes", json={"text": "Skills: Python, Docker\nasha@example.com\n4 years of experience"}, headers=auth
    )
    assert r.status_code == 201
    parsed = r.json()["parsed"]
    assert parsed["skills"] == ["Python", "Docker"] and parsed["experience_years"] == 4.0
    document = docx.Document()
    document.add_paragraph("Skills: Kafka and Redis")
    buf = io.BytesIO()
    document.save(buf)
    files = {"file": ("cv.docx", buf.getvalue(), "application/vnd.openxmlformats-officedocument.wordprocessingml.document")}
    r = await client.post("/v1/resumes", files=files, headers=auth)
    assert r.status_code == 201 and r.json()["parsed"]["skills"] == ["Kafka", "Redis"]


async def test_resume_parse_cache_hit(client, auth, app):
    body = {"text": "Skills: Go"}
    await client.post("/v1/resumes", json=body, headers=auth)
    await client.post("/v1/resumes", json=body, headers=auth)
    metrics = (await client.get("/metrics")).text
    assert 'applyforge_cache_lookups_total{kind="resume_parse",result="hit"} 1.0' in metrics


async def test_resume_errors(client, auth, app):
    assert (
        await client.post("/v1/resumes", files={"file": ("x.exe", b"\x00\x01", "application/x-msdownload")}, headers=auth)
    ).status_code == 415
    assert (await client.post("/v1/resumes", files={"file": ("x.txt", b"", "text/plain")}, headers=auth)).status_code == 422
    assert (await client.post("/v1/resumes", files={"other": ("x.txt", b"a", "text/plain")}, headers=auth)).status_code == 422
    assert (await client.post("/v1/resumes", json={"text": ""}, headers=auth)).status_code == 422
    app.state.settings.max_upload_bytes = 10
    assert (await client.post("/v1/resumes", files={"file": ("x.txt", b"a" * 50, "text/plain")}, headers=auth)).status_code == 413


# ---------- jobs / match ----------


async def test_jobs_cache_hit_and_match(client, seeded):
    first = await client.post("/v1/jobs", json=JOB, headers=seeded)
    assert first.status_code == 200 and first.json()["cached"] is False
    variant = {**JOB, "url": "https://boards.greenhouse.io/contoso/jobs/42/", "description": ""}
    second = await client.post("/v1/jobs", json=variant, headers=seeded)
    assert second.json() == {**first.json(), "cached": True}
    match = await client.post("/v1/match", json={"job_id": first.json()["job_id"]}, headers=seeded)
    assert match.status_code == 200
    assert match.json() == {"score": 50, "matched": ["Python", "FastAPI"], "missing": ["Kubernetes", "Kafka"]}


async def test_job_validation_and_404(client, auth):
    assert (await client.post("/v1/jobs", json={**JOB, "description": "x" * 50_001}, headers=auth)).status_code == 422
    assert (await client.post("/v1/jobs", json={**JOB, "url": "javascript:alert(1)"}, headers=auth)).status_code == 422
    assert (await client.post("/v1/match", json={"job_id": "missing"}, headers=auth)).status_code == 404


async def test_other_user_cannot_see_job(client, seeded):
    job_id = (await client.post("/v1/jobs", json=JOB, headers=seeded)).json()["job_id"]
    other = await register_and_login(client, "other@example.com")
    assert (await client.post("/v1/match", json={"job_id": job_id}, headers=other)).status_code == 404


# ---------- forms ----------

FIELDS = [
    {"field_id": "fn", "label": "First Name", "html_type": "text", "required": True},
    {
        "field_id": "np",
        "label": "Notice Period",
        "html_type": "select",
        "options": ["Select", "Immediate", "1 month", "2 months", "3 months"],
    },
    {"field_id": "wa", "label": "Are you legally authorized to work in India?", "html_type": "radio", "options": ["Yes", "No"]},
    {"field_id": "g", "label": "Gender", "html_type": "select", "options": ["Male", "Female"]},
    {"field_id": "pw", "label": "Create password", "html_type": "text"},
    {"field_id": "u", "label": "Code samples link", "html_type": "url"},
]


async def test_forms_map_contract(client, seeded):
    r = await client.post("/v1/forms/map", json={"platform": "greenhouse", "url": JOB["url"], "fields": FIELDS}, headers=seeded)
    assert r.status_code == 200
    m = {x["field_id"]: x for x in r.json()["mappings"]}
    assert set(m["fn"]) == {"field_id", "key", "value", "source", "confidence", "needs_review", "reason"}
    assert m["fn"]["value"] == "Asha" and not m["fn"]["needs_review"]
    assert m["np"]["value"] == "2 months"
    assert m["wa"]["value"] == "Yes" and m["wa"]["source"] == "explicit"
    assert m["g"]["value"] is None and m["g"]["needs_review"]
    assert m["pw"]["value"] is None and m["pw"]["key"] == "unknown"
    assert r.json()["template_hit"] is False


async def test_forms_map_template_hit_on_second_call(client, seeded, app):
    class KeyLLM:
        name = "key"

        async def complete_json(self, system, user, schema, timeout):
            return {"fields": [{"field_id": "u", "key": "github_url", "confidence": 0.9}]}

    app.state.llm_factory = lambda settings, api_key=None: KeyLLM()
    body = {"platform": "lever", "fields": [{"field_id": "u", "label": "Code samples link"}]}
    first = await client.post("/v1/forms/map", json=body, headers=seeded)
    assert first.json()["template_hit"] is False and first.json()["mappings"][0]["source"] == "llm"
    app.state.llm_factory = lambda settings, api_key=None: StubProvider(fail=True)
    second = await client.post("/v1/forms/map", json=body, headers=seeded)
    assert second.json()["template_hit"] is True
    assert second.json()["mappings"][0]["source"] == "template"
    assert second.json()["mappings"][0]["value"] == "https://github.com/asha-verma-example"


async def test_forms_map_limits(client, auth):
    too_many = [{"field_id": str(i), "label": "x"} for i in range(301)]
    assert (await client.post("/v1/forms/map", json={"fields": too_many}, headers=auth)).status_code == 422
    assert (
        await client.post("/v1/forms/map", json={"fields": [{"field_id": "a", "html_type": "bogus"}]}, headers=auth)
    ).status_code == 422


# ---------- answers ----------


async def test_answers_with_job(client, seeded):
    job_id = (await client.post("/v1/jobs", json=JOB, headers=seeded)).json()["job_id"]
    body = {
        "job_id": job_id,
        "questions": [
            {"field_id": "q1", "label": "Why do you want to work at Contoso?", "maxlength": 400},
            {"field_id": "q2", "label": "What is your gender?", "maxlength": None},
            {"field_id": "q3", "label": "Current company", "maxlength": 5},
        ],
    }
    r = await client.post("/v1/answers", json=body, headers=seeded)
    assert r.status_code == 200
    a = {x["field_id"]: x for x in r.json()["answers"]}
    assert "Contoso" in a["q1"]["text"] and a["q1"]["needs_review"] and a["q1"]["grounding"]
    assert a["q2"]["text"] == "" and a["q2"]["needs_review"]
    assert len(a["q3"]["text"]) <= 5


async def test_answers_errors(client, seeded):
    assert (
        await client.post("/v1/answers", json={"job_id": "nope", "questions": [{"field_id": "a", "label": "b"}]}, headers=seeded)
    ).status_code == 404
    assert (await client.post("/v1/answers", json={"questions": []}, headers=seeded)).status_code == 422


# ---------- validate ----------


async def test_validate(client, auth):
    fields = [
        {"field_id": "e", "label": "Email", "html_type": "email", "required": True},
        {"field_id": "s", "label": "Notice", "html_type": "select", "options": ["1 month", "2 months"]},
    ]
    bad = await client.post("/v1/validate", json={"fields": fields, "values": {"e": "nope", "s": "6 months"}}, headers=auth)
    assert bad.status_code == 200 and bad.json()["ok"] is False
    assert {i["code"] for i in bad.json()["issues"]} == {"invalid_email", "invalid_option"}
    good = await client.post("/v1/validate", json={"fields": fields, "values": {"e": "a@b.co", "s": "2 months"}}, headers=auth)
    assert good.json() == {"ok": True, "issues": []}


# ---------- applications ----------

APP = {
    "job_url": JOB["url"],
    "company": "Contoso",
    "title": "Platform Engineer",
    "platform": "greenhouse",
    "form_fingerprint": "fp-1",
    "status": "filled",
    "approved_at": None,
}


async def test_applications_lifecycle(client, auth, app):
    created = await client.post("/v1/applications", json=APP, headers=auth)
    assert created.status_code == 201
    app_id = created.json()["id"]
    assert created.json()["job_url"] == "https://boards.greenhouse.io/contoso/jobs/42"
    # still open (filled): the same job again updates the row instead of 409
    again = await client.post(
        "/v1/applications",
        json={**APP, "job_url": "https://boards.greenhouse.io/contoso/jobs/42", "status": "approved",
              "approved_at": "2026-12-29T10:00:00Z"},
        headers=auth,
    )
    assert again.status_code == 201 and again.json()["id"] == app_id and again.json()["attempt"] == 1
    patched = await client.patch(f"/v1/applications/{app_id}", json={"status": "submitted"}, headers=auth)
    assert patched.status_code == 200 and patched.json()["status"] == "submitted"
    dup = await client.post("/v1/applications", json=APP, headers=auth)
    assert dup.status_code == 409 and dup.json() == {"detail": "duplicate", "existing_id": app_id}
    override = await client.post(
        "/v1/applications",
        json={"job_url": APP["job_url"], "override_duplicate": True, "status": "approved", "approved_at": "2026-12-29T11:00:00Z"},
        headers=auth,
    )
    body = override.json()
    assert override.status_code == 201 and body["id"] == app_id and body["attempt"] == 2
    assert (body["company"], body["title"], body["platform"], body["form_fingerprint"]) == (
        "Contoso", "Platform Engineer", "greenhouse", "fp-1"
    )
    listed = await client.get("/v1/applications", params={"status": "approved"}, headers=auth)
    assert [a["id"] for a in listed.json()] == [app_id]
    assert (await client.get("/v1/applications", params={"status": "draft"}, headers=auth)).json() == []
    assert (await client.get("/v1/applications", params={"status": "bogus"}, headers=auth)).status_code == 422
    assert (await client.get(f"/v1/applications/{app_id}", headers=auth)).json()["status"] == "approved"
    patched = await client.patch(f"/v1/applications/{app_id}", json={"status": "unverified"}, headers=auth)
    assert patched.status_code == 200 and patched.json()["status"] == "unverified"
    patched = await client.patch(f"/v1/applications/{app_id}", json={"status": "submitted"}, headers=auth)
    assert patched.status_code == 200 and patched.json()["status"] == "submitted"
    assert (await client.patch(f"/v1/applications/{app_id}", json={"status": "nope"}, headers=auth)).status_code == 422
    async with app.state.db.sessionmaker() as s:
        actions = (await s.scalars(select(AuditLog.action))).all()
    assert {"application.create", "application.update", "application.override_duplicate", "application.status"} <= set(
        actions
    )


async def test_application_illegal_transitions_409(client, auth):
    created = (await client.post("/v1/applications", json={**APP, "status": "draft"}, headers=auth)).json()
    url = f"/v1/applications/{created['id']}"
    r = await client.patch(url, json={"status": "unverified"}, headers=auth)
    assert r.status_code == 409
    assert r.json() == {
        "detail": "illegal status transition: draft -> unverified",
        "from": "draft",
        "to": "unverified",
        "allowed": ["approved", "filled", "withdrawn"],
    }
    assert (await client.patch(url, json={"status": "approved"}, headers=auth)).json()["approved_at"]
    assert (await client.patch(url, json={"status": "failed"}, headers=auth)).status_code == 200
    assert (await client.patch(url, json={"status": "approved"}, headers=auth)).status_code == 409  # failed -> draft first
    retry = await client.patch(url, json={"status": "draft"}, headers=auth)
    assert retry.status_code == 200 and retry.json()["approved_at"] is None
    assert (await client.patch(url, json={"status": "withdrawn"}, headers=auth)).status_code == 200
    assert (await client.patch(url, json={"status": "draft"}, headers=auth)).status_code == 409  # withdrawn is final


async def test_retry_after_refused_submit_reuses_the_row(client, auth):
    """Approve -> submit refused (back to filled) -> Approve again: no 409, same row, new approval."""
    body = {**APP, "status": "approved", "approved_at": "2026-12-29T10:00:00Z"}
    first = (await client.post("/v1/applications", json=body, headers=auth)).json()
    refused = await client.patch(f"/v1/applications/{first['id']}", json={"status": "filled"}, headers=auth)
    assert refused.status_code == 200 and refused.json()["approved_at"] is None
    again = await client.post(
        "/v1/applications", json={**body, "approved_at": "2026-12-29T10:05:00Z", "form_fingerprint": "fp-2"}, headers=auth
    )
    assert again.status_code == 201 and again.json()["id"] == first["id"]
    assert again.json()["form_fingerprint"] == "fp-2" and again.json()["approved_at"].startswith("2026-12-29T10:05")


async def test_application_submit_needs_approval_and_404(client, auth):
    r = await client.post("/v1/applications", json={**APP, "status": "submitted"}, headers=auth)
    assert r.status_code == 422 and "approval" in r.json()["detail"]
    created = (await client.post("/v1/applications", json=APP, headers=auth)).json()
    r = await client.patch(f"/v1/applications/{created['id']}", json={"status": "submitted"}, headers=auth)
    assert r.status_code == 422
    assert (await client.get("/v1/applications/missing", headers=auth)).status_code == 404
    assert (await client.patch("/v1/applications/missing", json={"status": "failed"}, headers=auth)).status_code == 404
    other = await register_and_login(client, "other@example.com")
    assert (await client.get(f"/v1/applications/{created['id']}", headers=other)).status_code == 404


# ---------- settings ----------


async def test_llm_key_stored_encrypted_and_used(client, seeded, app):
    r = await client.put("/v1/settings/llm-key", json={"provider": "openai", "api_key": "sk-user-secret-123"}, headers=seeded)
    assert r.status_code == 204 and r.content == b""
    r = await client.put("/v1/settings/llm-key", json={"provider": "openai", "api_key": "sk-user-secret-456"}, headers=seeded)
    assert r.status_code == 204
    async with app.state.db.sessionmaker() as s:
        rows = (await s.scalars(select(ApiKey))).all()
    assert len(rows) == 1 and "sk-user" not in rows[0].encrypted_key
    seen = {}

    def factory(settings, api_key=None):
        seen["key"] = api_key
        return build_provider(settings, api_key)

    app.state.settings.llm_provider = "openai"
    app.state.llm_factory = factory
    await client.post("/v1/answers", json={"questions": [{"field_id": "a", "label": "Current company"}]}, headers=seeded)
    assert seen["key"] == "sk-user-secret-456"
    bad = await client.put("/v1/settings/llm-key", json={"provider": "mystery", "api_key": "x" * 10}, headers=seeded)
    assert bad.status_code == 422


# ---------- cross-cutting ----------


async def test_rate_limit_429(settings, cache):
    settings.rate_limit_per_min = 3
    application = create_app(settings, cache=cache)
    async with application.router.lifespan_context(application):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=application), base_url="http://t") as c:
            settings.rate_limit_per_min = 1000
            headers = await register_and_login(c)
            application.state.rate_limiter.limit = 3
            codes = [(await c.get("/v1/profile", headers=headers)).status_code for _ in range(4)]
            assert codes == [200, 200, 200, 429]
            r = await c.get("/v1/profile", headers=headers)
            assert r.status_code == 429 and 1 <= int(r.headers["retry-after"]) <= 60
            assert "applyforge_rate_limited_total 2.0" in (await c.get("/metrics")).text


async def test_auth_endpoints_rate_limited_by_ip(client, app):
    app.state.rate_limiter.limit = 2
    codes = [
        (await client.post("/v1/auth/token", json={"email": "a@b.co", "password": "whatever-1"})).status_code for _ in range(3)
    ]
    assert codes == [401, 401, 429]


async def test_app_works_when_redis_is_down(settings):
    application = create_app(settings, cache=RedisCache(BrokenRedis()))
    async with application.router.lifespan_context(application):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=application), base_url="http://t") as c:
            headers = await register_and_login(c)
            r = await c.post("/v1/jobs", json=JOB, headers=headers)
            assert r.status_code == 200 and r.json()["cached"] is False
            ready = await c.get("/readyz")
            assert ready.status_code == 200 and ready.json()["checks"]["cache"] == "degraded"


async def test_readyz_fails_when_db_down(client, app):
    await app.state.db.dispose()
    app.state.db.ping = _false
    r = await client.get("/readyz")
    assert r.status_code == 503 and r.json()["checks"]["database"] == "fail"


async def _false():
    return False


async def _preflight(client, origin):
    return await client.options(
        "/v1/forms/map",
        headers={
            "Origin": origin,
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "authorization,content-type",
        },
    )


async def test_cors_allows_only_listed_extension_ids(settings):
    listed = "abcdefghijklmnopabcdefghijklmnop"
    other = "ponmlkjihgfedcbaponmlkjihgfedcba"
    application = create_app(settings.model_copy(update={"cors_extension_ids": [listed]}), cache=InMemoryCache())
    async with application.router.lifespan_context(application):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=application), base_url="http://t") as c:
            ok = await _preflight(c, f"chrome-extension://{listed}")
            assert ok.status_code == 200 and ok.headers["access-control-allow-origin"] == f"chrome-extension://{listed}"
            bad = await _preflight(c, f"chrome-extension://{other}")
            assert bad.status_code == 400 and "access-control-allow-origin" not in bad.headers
            dev = await _preflight(c, "http://localhost:5173")
            assert dev.headers["access-control-allow-origin"] == "http://localhost:5173"
            evil = await _preflight(c, "https://evil.example.com")
            assert "access-control-allow-origin" not in evil.headers


async def test_cors_default_allows_no_extension(client):
    r = await _preflight(client, "chrome-extension://abcdefghijklmnopabcdefghijklmnop")
    assert "access-control-allow-origin" not in r.headers


async def test_body_too_large(client, auth):
    r = await client.post(
        "/v1/validate", content=b"x" * (6 * 1024 * 1024 + 1), headers={**auth, "content-type": "application/json"}
    )
    assert r.status_code == 413


async def test_unhandled_errors_are_generic(settings, cache):
    application = create_app(settings, cache=cache)

    @application.get("/boom")
    async def boom():
        raise RuntimeError("secret detail asha@example.com")

    async with application.router.lifespan_context(application):
        transport = httpx.ASGITransport(app=application, raise_app_exceptions=False)
        async with httpx.AsyncClient(transport=transport, base_url="http://t") as c:
            r = await c.get("/boom")
    assert r.status_code == 500 and r.json() == {"detail": "internal error"}


async def test_undecryptable_user_key_falls_back_to_server_key(client, seeded, app):
    await client.put("/v1/settings/llm-key", json={"provider": "gemini", "api_key": "gem-user-key-1"}, headers=seeded)
    async with app.state.db.sessionmaker() as s:
        row = await s.scalar(select(ApiKey))
        row.encrypted_key = "corrupted"
        await s.commit()
    seen = {}

    def factory(settings, api_key=None):
        seen["key"] = api_key
        return StubProvider()

    app.state.settings.llm_provider = "gemini"
    app.state.llm_factory = factory
    r = await client.post("/v1/answers", json={"questions": [{"field_id": "a", "label": "Why us?"}]}, headers=seeded)
    assert r.status_code == 200 and seen["key"] is None


async def test_metrics_use_route_templates(client, auth):
    await client.get("/v1/applications/abc123", headers=auth)
    text = (await client.get("/metrics")).text
    assert 'route="/v1/applications/{app_id}"' in text and "abc123" not in text
