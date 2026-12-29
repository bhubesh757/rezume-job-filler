"""Run against real Postgres and Redis.

    TEST_DATABASE_URL=postgresql+psycopg://postgres@127.0.0.1:5440/applyforge_test \
    TEST_REDIS_URL=redis://localhost:6390/0 python -m pytest -m integration

Skipped when the variables are not set. The Postgres database is migrated with Alembic and downgraded afterwards;
the Redis database is flushed. Use throwaway instances only.
"""

import asyncio
import os
from pathlib import Path

import httpx
import pytest
from alembic import command
from alembic.config import Config

from applyforge.cache import RedisCache
from applyforge.config import Settings
from applyforge.main import create_app
from applyforge.ratelimit import RateLimiter
from tests.conftest import TEST_SECRET, register_and_login

DB_URL = os.environ.get("TEST_DATABASE_URL")
REDIS_URL = os.environ.get("TEST_REDIS_URL")
ROOT = Path(__file__).resolve().parents[2]

pytestmark = pytest.mark.integration
needs_redis = pytest.mark.skipif(not REDIS_URL, reason="TEST_REDIS_URL not set")
needs_pg = pytest.mark.skipif(not DB_URL, reason="TEST_DATABASE_URL not set")


@pytest.fixture
async def redis_cache():
    cache = RedisCache.from_url(REDIS_URL)
    await cache._client.flushdb()
    yield cache
    await cache._client.flushdb()
    await cache.close()


@needs_redis
async def test_real_redis_cache_and_ttl(redis_cache):
    await redis_cache.set("af:v1:jd:abc", {"description": "x"}, 86400)
    assert await redis_cache.get("af:v1:jd:abc") == {"description": "x"}
    assert 86000 < await redis_cache._client.ttl("af:v1:jd:abc") <= 86400
    await redis_cache.set("af:v1:tpl:lever:1", {"key": "email"}, 60)
    assert await redis_cache.invalidate("af:v1:tpl:") == 1
    assert await redis_cache.ping()


@needs_redis
async def test_real_redis_rate_limit_shared_across_instances(redis_cache):
    other = RedisCache.from_url(REDIS_URL)
    try:
        a, b = RateLimiter(redis_cache, 3), RateLimiter(other, 3)
        results = [(await (a if i % 2 else b).hit("user:x")).allowed for i in range(5)]
        assert results == [True, True, True, False, False]
    finally:
        await other.close()


@needs_redis
async def test_unreachable_redis_is_bypassed():
    cache = RedisCache.from_url("redis://127.0.0.1:1/0", timeout=0.2)
    assert await cache.get("x") is None and await cache.incr("x", 5) is None and not await cache.ping()
    await cache.close()


@pytest.fixture
def migrated_pg():
    cfg = Config(str(ROOT / "alembic.ini"))
    cfg.attributes["database_url"] = DB_URL
    cfg.attributes["configure_logger"] = False
    command.upgrade(cfg, "head")
    yield
    command.downgrade(cfg, "base")


@needs_pg
@needs_redis
async def test_full_flow_on_postgres_and_redis(migrated_pg, redis_cache):
    settings = Settings(
        app_env="test",
        jwt_secret=TEST_SECRET,
        database_url=DB_URL,
        redis_url=REDIS_URL,
        auto_create_tables=False,
        rate_limit_per_min=1000,
        _env_file=None,
    )
    app = create_app(settings, cache=redis_cache)
    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t") as c:
            ready = await c.get("/readyz")
            assert ready.json()["checks"] == {"database": "ok", "cache": "ok", "cache_backend": "redis"}
            auth = await register_and_login(c, "pg@example.com")
            profile = {
                "full_name": "Asha Verma",
                "skills": ["Python", "Redis"],
                "notice_period_days": 30,
                "explicit_answers": {"work_authorization": "Yes"},
            }
            assert (await c.put("/v1/profile", json=profile, headers=auth)).status_code == 200
            job = {
                "url": "https://jobs.lever.co/contoso/1?utm_source=x",
                "title": "Engineer",
                "company": "Contoso",
                "description": "Python and Kafka",
            }
            first = (await c.post("/v1/jobs", json=job, headers=auth)).json()
            again = (await c.post("/v1/jobs", json=job, headers=auth)).json()
            assert first["cached"] is False and again["cached"] is True and again["job_id"] == first["job_id"]
            match = (await c.post("/v1/match", json={"job_id": first["job_id"]}, headers=auth)).json()
            assert match["matched"] == ["Python"] and match["missing"] == ["Kafka"]
            fields = [
                {
                    "field_id": "n",
                    "label": "Notice period",
                    "html_type": "select",
                    "options": ["Immediate", "30 days", "60 days"],
                },
                {"field_id": "w", "label": "Authorized to work in India?", "html_type": "radio", "options": ["Yes", "No"]},
            ]
            mapped = (await c.post("/v1/forms/map", json={"platform": "lever", "fields": fields}, headers=auth)).json()
            assert [m["value"] for m in mapped["mappings"]] == ["30 days", "Yes"]
            answers = await c.post(
                "/v1/answers",
                json={
                    "job_id": first["job_id"],
                    "questions": [{"field_id": "q", "label": "Why do you want to work at Contoso?"}],
                },
                headers=auth,
            )
            assert answers.status_code == 200
            body = {
                "job_url": job["url"],
                "company": "Contoso",
                "title": "Engineer",
                "status": "submitted",
                "approved_at": "2026-12-29T10:00:00Z",
            }
            racing = await asyncio.gather(*(c.post("/v1/applications", json=body, headers=auth) for _ in range(4)))
            codes = sorted(r.status_code for r in racing)
            assert codes.count(201) == 1 and codes.count(409) == 3
            ids = {r.json().get("id") or r.json().get("existing_id") for r in racing}
            assert len(ids) == 1
            assert (
                await c.put("/v1/settings/llm-key", json={"provider": "gemini", "api_key": "gem-key-123456"}, headers=auth)
            ).status_code == 204
