"""Fixed-window rate limit per subject (user id or client IP) per minute, stored in the cache.

If the shared cache is unavailable the limiter falls back to an in-process window, so limits still hold
per instance.
"""

from __future__ import annotations

import time
from collections.abc import Callable
from dataclasses import dataclass

from fastapi import HTTPException, status

from .cache import CacheManager, InMemoryCache, ratelimit_key

WINDOW_SECONDS = 60


@dataclass
class RateDecision:
    allowed: bool
    count: int
    limit: int
    retry_after: int


class RateLimiter:
    def __init__(self, cache: CacheManager, limit: int, clock: Callable[[], float] = time.time):
        self.cache = cache
        self.limit = limit
        self.clock = clock
        self._fallback = InMemoryCache(clock=clock)

    async def hit(self, subject: str) -> RateDecision:
        now = self.clock()
        window = int(now // WINDOW_SECONDS)
        retry_after = max(1, WINDOW_SECONDS - int(now % WINDOW_SECONDS))
        key = ratelimit_key(subject, window)
        count = await self.cache.incr(key, WINDOW_SECONDS + 1)
        if count is None:
            count = await self._fallback.incr(key, WINDOW_SECONDS + 1) or 1
        return RateDecision(count <= self.limit, count, self.limit, retry_after)

    async def enforce(self, subject: str) -> RateDecision:
        decision = await self.hit(subject)
        if not decision.allowed:
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail="rate limit exceeded",
                headers={"Retry-After": str(decision.retry_after), "X-RateLimit-Limit": str(decision.limit)},
            )
        return decision
