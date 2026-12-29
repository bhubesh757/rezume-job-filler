import fakeredis
import pytest

from applyforge.cache import (
    TTL_ADAPTER,
    TTL_JD,
    TTL_MAP_TEMPLATE,
    TTL_RESUME_PARSE,
    InMemoryCache,
    NullCache,
    RedisCache,
    adapter_key,
    build_cache,
    jd_key,
    resume_parse_key,
    template_key,
)


class Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


def test_ttls_and_keys():
    assert (TTL_JD, TTL_ADAPTER, TTL_RESUME_PARSE, TTL_MAP_TEMPLATE) == (86400, 3600, 604800, 604800)
    assert jd_key("h") == "af:v1:jd:h"
    assert adapter_key("Workday") == "af:v1:adapter:workday"
    assert resume_parse_key("s") == "af:v1:resume:s"
    assert template_key("Lever", "sig") == "af:v1:tpl:lever:sig"


async def test_memory_cache_ttl_expiry():
    clock = Clock()
    c = InMemoryCache(clock=clock)
    await c.set("k", {"a": 1}, ttl=10)
    assert await c.get("k") == {"a": 1}
    assert await c.ttl("k") == pytest.approx(10)
    clock.now += 11
    assert await c.get("k") is None
    assert await c.ttl("k") is None


async def test_memory_invalidate_prefix_and_delete():
    c = InMemoryCache()
    for k in ("af:v1:tpl:a:1", "af:v1:tpl:a:2", "af:v1:jd:x"):
        await c.set(k, 1, 60)
    assert await c.invalidate("af:v1:tpl:") == 2
    assert await c.get("af:v1:jd:x") == 1
    await c.delete("af:v1:jd:x")
    assert await c.get("af:v1:jd:x") is None


async def test_memory_incr_and_eviction():
    clock = Clock()
    c = InMemoryCache(clock=clock, max_entries=2)
    assert await c.incr("n", 5) == 1 and await c.incr("n", 5) == 2
    clock.now += 6
    assert await c.incr("n", 5) == 1
    await c.set("a", 1, 100)
    await c.set("b", 2, 100)
    assert len(c._data) <= 2


async def test_get_or_set_hits_and_skips_none():
    c = InMemoryCache()
    calls = []

    async def factory():
        calls.append(1)
        return {"v": 1}

    assert await c.get_or_set("k", 60, factory) == ({"v": 1}, False)
    assert await c.get_or_set("k", 60, factory) == ({"v": 1}, True)
    assert len(calls) == 1

    async def none():
        return None

    assert await c.get_or_set("n", 60, none) == (None, False)
    assert await c.get("n") is None


async def test_redis_cache_roundtrip_ttl_invalidate(fake_redis):
    c = RedisCache(fake_redis)
    await c.set("af:v1:jd:1", {"d": "x"}, TTL_JD)
    assert await c.get("af:v1:jd:1") == {"d": "x"}
    assert 0 < await fake_redis.ttl("af:v1:jd:1") <= TTL_JD
    await c.set("af:v1:tpl:a:1", "k", 60)
    await c.set("af:v1:tpl:a:2", "k", 60)
    assert await c.invalidate("af:v1:tpl:") == 2
    assert await c.get("af:v1:jd:1") == {"d": "x"}
    assert await c.incr("ctr", 60) == 1 and await c.incr("ctr", 60) == 2
    assert 0 < await fake_redis.ttl("ctr") <= 60
    assert await c.ping()
    await c.delete("af:v1:jd:1")
    assert await c.get("af:v1:jd:1") is None


async def test_redis_bad_json_is_miss(fake_redis):
    await fake_redis.set("raw", "{not json")
    assert await RedisCache(fake_redis).get("raw") is None


class BrokenRedis:
    """Every command fails like a dead Redis."""

    def __getattr__(self, name):
        async def fail(*args, **kwargs):
            raise ConnectionError("redis down")

        return fail

    def scan_iter(self, *a, **k):
        raise ConnectionError("redis down")


async def test_redis_down_is_bypassed(caplog):
    c = RedisCache(BrokenRedis())
    assert await c.get("k") is None
    await c.set("k", 1, 10)
    await c.delete("k")
    assert await c.invalidate("af:") == 0
    assert await c.incr("k", 10) is None
    assert await c.ping() is False
    value, hit = await c.get_or_set("k", 10, lambda: _async(5))
    assert (value, hit) == (5, False)
    assert "cache bypass" in caplog.text
    await c.close()


async def _async(v):
    return v


async def test_fakeredis_server_down():
    server = fakeredis.FakeServer()
    server.connected = False
    c = RedisCache(fakeredis.FakeAsyncRedis(server=server, decode_responses=True))
    assert await c.get("x") is None
    assert await c.incr("x", 5) is None


async def test_null_cache():
    c = NullCache()
    await c.set("k", 1, 10)
    assert await c.get("k") is None and await c.incr("k", 1) is None and await c.invalidate("k") == 0
    assert await c.ping()
    await c.delete("k")


def test_build_cache_selection():
    assert isinstance(build_cache(None), InMemoryCache)
    assert isinstance(build_cache("redis://localhost:6399/0"), RedisCache)
