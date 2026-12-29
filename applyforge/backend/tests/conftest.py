from __future__ import annotations

import fakeredis
import httpx
import pytest

from applyforge.cache import RedisCache
from applyforge.config import Settings
from applyforge.main import create_app
from applyforge.schemas import CandidateProfile

TEST_SECRET = "test-secret-" + "x" * 40


@pytest.fixture
def settings(tmp_path) -> Settings:
    return Settings(
        app_env="test",
        jwt_secret=TEST_SECRET,
        database_url=f"sqlite+aiosqlite:///{tmp_path}/test.db",
        redis_url=None,
        llm_provider="stub",
        rate_limit_per_min=1000,
        _env_file=None,
    )


@pytest.fixture
async def fake_redis():
    client = fakeredis.FakeAsyncRedis(decode_responses=True)
    yield client
    await client.flushall()
    await client.aclose()


@pytest.fixture
def cache(fake_redis) -> RedisCache:
    return RedisCache(fake_redis)


@pytest.fixture
async def app(settings, cache):
    application = create_app(settings, cache=cache)
    async with application.router.lifespan_context(application):
        yield application


@pytest.fixture
async def client(app):
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
        yield c


async def register_and_login(
    client: httpx.AsyncClient, email: str = "asha@example.com", password: str = "correct-horse-battery"
) -> dict[str, str]:
    r = await client.post("/v1/auth/register", json={"email": email, "password": password})
    assert r.status_code == 201, r.text
    r = await client.post("/v1/auth/token", json={"email": email, "password": password})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


@pytest.fixture
async def auth(client) -> dict[str, str]:
    return await register_and_login(client)


@pytest.fixture
def profile() -> CandidateProfile:
    """Synthetic candidate. Not a real person."""
    return CandidateProfile(
        full_name="Asha Verma",
        first_name="Asha",
        last_name="Verma",
        email="asha.verma@example.com",
        phone="+91 90000 12345",
        current_location="Bengaluru, Karnataka",
        city="Bengaluru",
        country="India",
        preferred_locations=["Bengaluru", "Hyderabad"],
        linkedin_url="https://www.linkedin.com/in/asha-verma-example",
        github_url="https://github.com/asha-verma-example",
        portfolio_url="https://asha-verma.example.com",
        current_company="Northwind Labs",
        current_title="Backend Engineer",
        total_experience_years=4,
        skills=["Python", "FastAPI", "PostgreSQL", "Redis", "Docker"],
        target_roles=["Backend Engineer"],
        education=[{"degree": "MCA", "school": "Lakeside Institute of Technology", "graduation_year": 2021}],
        current_ctc_lpa=12,
        expected_ctc_lpa="18",
        notice_period_days=60,
        willing_to_relocate=True,
        summary="Backend engineer building Python APIs on PostgreSQL and Redis.",
        explicit_answers={"work_authorization": "Yes", "requires_sponsorship": "No"},
    )
