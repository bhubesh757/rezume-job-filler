import pytest

from applyforge.cache import InMemoryCache, jd_key
from applyforge.db import Database
from applyforge.models import User
from applyforge.schemas import JobIn
from applyforge.services.adapters import AdapterRegistry, detect_platform
from applyforge.services.job_service import JobService, canonicalize_url, url_hash


@pytest.mark.parametrize(
    ("raw", "canonical"),
    [
        ("https://WWW.Example.com/jobs/123/?utm_source=linkedin&utm_medium=social", "https://example.com/jobs/123"),
        ("https://boards.greenhouse.io/acme/jobs/42?gh_src=abc&gh_jid=42", "https://boards.greenhouse.io/acme/jobs/42?gh_jid=42"),
        ("https://jobs.lever.co/acme/uuid?lever-source=LinkedIn#apply", "https://jobs.lever.co/acme/uuid"),
        ("https://www.naukri.com/job-listings-x?src=jobsearchDesk&sid=1&xp=2", "https://naukri.com/job-listings-x?sid=1&xp=2"),
        ("http://example.com:80/a/", "http://example.com/a"),
        ("https://example.com:8443/a?b=2&a=1&fbclid=z", "https://example.com:8443/a?a=1&b=2"),
        ("https://example.com", "https://example.com/"),
    ],
)
def test_canonicalize(raw, canonical):
    assert canonicalize_url(raw) == canonical


def test_hash_ignores_tracking_and_case():
    a = url_hash("https://Example.com/jobs/1?utm_campaign=x&gclid=1")
    assert a == url_hash("https://example.com/jobs/1/") and len(a) == 64
    assert a != url_hash("https://example.com/jobs/2")


@pytest.mark.parametrize(
    ("url", "declared", "platform"),
    [
        ("https://acme.wd5.myworkdayjobs.com/x", "", "workday"),
        ("https://boards.greenhouse.io/acme/jobs/1", "generic", "greenhouse"),
        ("https://jobs.lever.co/acme/1", "", "lever"),
        ("https://www.naukri.com/job-listings-1", "", "naukri"),
        ("https://example.com/careers", "", "generic"),
        ("https://example.com/careers", "Lever", "lever"),
        ("https://example.com/careers", "customats", "customats"),
    ],
)
def test_detect_platform(url, declared, platform):
    assert detect_platform(url, declared) == platform


async def test_adapter_registry_cached():
    cache = InMemoryCache()
    registry = AdapterRegistry(cache)
    assert (await registry.get("Workday"))["multi_step"] is True
    assert await cache.get("af:v1:adapter:workday") is not None
    assert (await registry.get("unknown-ats"))["platform"] == "generic"


async def test_job_upsert_and_jd_cache(tmp_path):
    db = Database(f"sqlite+aiosqlite:///{tmp_path}/j.db")
    await db.create_all()
    cache = InMemoryCache()
    async with db.sessionmaker() as s:
        s.add(User(id="u1", email="a@example.com", password_hash="x"))
        s.add(User(id="u2", email="b@example.com", password_hash="x"))
        await s.commit()
        svc = JobService(s, cache)
        first = await svc.upsert(
            "u1", JobIn(url="https://example.com/j/1?utm_source=x", title="Engineer", company="Contoso", description="Python")
        )
        assert not first.cached and await cache.get(jd_key(first.job.url_hash))
        again = await svc.upsert("u1", JobIn(url="https://example.com/j/1", title=""))
        assert again.cached and again.job.id == first.job.id and again.job.title == "Engineer"
        other = await svc.upsert("u2", JobIn(url="https://example.com/j/1"))
        assert other.cached and other.job.id != first.job.id and other.job.description == "Python"
        assert await svc.get("u1", first.job.id) is not None
        assert await svc.get("u2", first.job.id) is None
    await db.dispose()
