import pytest
from fastapi import HTTPException

from applyforge.cache import InMemoryCache, NullCache, RedisCache
from applyforge.ratelimit import RateLimiter


class Clock:
    def __init__(self, now=6000.0):
        self.now = now

    def __call__(self):
        return self.now


async def test_fixed_window_blocks_then_resets():
    clock = Clock(6000.0 + 15)
    limiter = RateLimiter(InMemoryCache(clock=clock), limit=3, clock=clock)
    for _ in range(3):
        assert (await limiter.hit("user:1")).allowed
    decision = await limiter.hit("user:1")
    assert not decision.allowed and decision.retry_after == 45
    assert (await limiter.hit("user:2")).allowed  # per user
    clock.now += 45
    assert (await limiter.hit("user:1")).allowed  # new window


async def test_enforce_raises_429_with_retry_after():
    clock = Clock()
    limiter = RateLimiter(InMemoryCache(clock=clock), limit=1, clock=clock)
    await limiter.enforce("u")
    with pytest.raises(HTTPException) as exc:
        await limiter.enforce("u")
    assert exc.value.status_code == 429
    assert exc.value.headers["Retry-After"] == "60"


async def test_falls_back_to_local_window_when_cache_unavailable():
    clock = Clock()
    limiter = RateLimiter(NullCache(), limit=2, clock=clock)
    assert (await limiter.hit("u")).allowed and (await limiter.hit("u")).allowed
    assert not (await limiter.hit("u")).allowed


async def test_shared_window_on_redis(fake_redis):
    clock = Clock()
    a = RateLimiter(RedisCache(fake_redis), limit=2, clock=clock)
    b = RateLimiter(RedisCache(fake_redis), limit=2, clock=clock)  # second instance, same Redis
    await a.hit("u")
    await b.hit("u")
    assert not (await a.hit("u")).allowed
