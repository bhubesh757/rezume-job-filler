"""Cache layer: Redis in production, in-process for dev/tests, Null to disable.

Every cache failure is logged and bypassed (the request still succeeds). Templates cache only
field_signature -> FieldKey, never values or PII.
"""

from __future__ import annotations

import asyncio
import json
import logging
import time
from abc import ABC, abstractmethod
from collections.abc import Awaitable, Callable
from typing import Any

logger = logging.getLogger("applyforge.cache")

PREFIX = "af:v1:"
TTL_JD = 24 * 3600
TTL_ADAPTER = 3600
TTL_RESUME_PARSE = 7 * 24 * 3600
TTL_MAP_TEMPLATE = 7 * 24 * 3600


def jd_key(url_hash: str) -> str:
    return f"{PREFIX}jd:{url_hash}"


def adapter_key(platform: str) -> str:
    return f"{PREFIX}adapter:{platform.lower()}"


def resume_parse_key(content_sha256: str) -> str:
    return f"{PREFIX}resume:{content_sha256}"


def template_key(platform: str, field_signature: str) -> str:
    return f"{PREFIX}tpl:{platform.lower()}:{field_signature}"


def revoked_key(jti: str) -> str:
    return f"{PREFIX}revoked:{jti}"


def ratelimit_key(subject: str, window: int) -> str:
    return f"{PREFIX}rl:{subject}:{window}"


class CacheManager(ABC):
    name = "abstract"

    @abstractmethod
    async def get(self, key: str) -> Any | None: ...

    @abstractmethod
    async def set(self, key: str, value: Any, ttl: int) -> None: ...

    @abstractmethod
    async def delete(self, key: str) -> None: ...

    @abstractmethod
    async def invalidate(self, prefix: str) -> int: ...

    @abstractmethod
    async def incr(self, key: str, ttl: int) -> int | None:
        """Atomic counter with expiry on first increment; None when the backend is unavailable."""

    @abstractmethod
    async def ping(self) -> bool: ...

    async def close(self) -> None:
        return None

    async def get_or_set(self, key: str, ttl: int, factory: Callable[[], Awaitable[Any]]) -> tuple[Any, bool]:
        """Returns (value, hit). A None result from the factory is not cached."""
        cached = await self.get(key)
        if cached is not None:
            return cached, True
        value = await factory()
        if value is not None:
            await self.set(key, value, ttl)
        return value, False


class NullCache(CacheManager):
    name = "null"

    async def get(self, key: str) -> Any | None:
        return None

    async def set(self, key: str, value: Any, ttl: int) -> None:
        return None

    async def delete(self, key: str) -> None:
        return None

    async def invalidate(self, prefix: str) -> int:
        return 0

    async def incr(self, key: str, ttl: int) -> int | None:
        return None

    async def ping(self) -> bool:
        return True


class InMemoryCache(CacheManager):
    name = "memory"

    def __init__(self, clock: Callable[[], float] = time.monotonic, max_entries: int = 10_000):
        self._data: dict[str, tuple[float, Any]] = {}
        self._clock = clock
        self._max = max_entries

    def _alive(self, key: str) -> tuple[float, Any] | None:
        item = self._data.get(key)
        if item is None:
            return None
        if item[0] <= self._clock():
            self._data.pop(key, None)
            return None
        return item

    async def get(self, key: str) -> Any | None:
        item = self._alive(key)
        return json.loads(item[1]) if item else None

    async def set(self, key: str, value: Any, ttl: int) -> None:
        if len(self._data) >= self._max and key not in self._data:
            now = self._clock()
            for k in [k for k, (exp, _) in self._data.items() if exp <= now]:
                self._data.pop(k, None)
            if len(self._data) >= self._max:
                self._data.pop(next(iter(self._data)))
        self._data[key] = (self._clock() + ttl, json.dumps(value))

    async def delete(self, key: str) -> None:
        self._data.pop(key, None)

    async def invalidate(self, prefix: str) -> int:
        keys = [k for k in self._data if k.startswith(prefix)]
        for k in keys:
            self._data.pop(k, None)
        return len(keys)

    async def incr(self, key: str, ttl: int) -> int | None:
        item = self._alive(key)
        if item is None:
            self._data[key] = (self._clock() + ttl, json.dumps(1))
            return 1
        value = int(json.loads(item[1])) + 1
        self._data[key] = (item[0], json.dumps(value))
        return value

    async def ttl(self, key: str) -> float | None:
        item = self._alive(key)
        return item[0] - self._clock() if item else None

    async def ping(self) -> bool:
        return True


class RedisCache(CacheManager):
    """Wraps a redis.asyncio client. Any error -> warning log + bypass."""

    name = "redis"

    def __init__(self, client: Any, timeout: float = 0.5):
        self._client = client
        self._timeout = timeout

    @classmethod
    def from_url(cls, url: str, timeout: float = 0.5) -> RedisCache:
        import redis.asyncio as redis

        client = redis.from_url(url, socket_timeout=timeout, socket_connect_timeout=timeout, decode_responses=True)
        return cls(client, timeout)

    async def _run(self, op: str, coro_factory: Callable[[], Awaitable[Any]], default: Any) -> Any:
        try:
            return await asyncio.wait_for(coro_factory(), timeout=self._timeout * 4)
        except Exception as error:
            logger.warning("cache bypass", extra={"cache_op": op, "error": type(error).__name__})
            return default

    async def get(self, key: str) -> Any | None:
        raw = await self._run("get", lambda: self._client.get(key), None)
        if raw is None:
            return None
        try:
            return json.loads(raw)
        except (TypeError, ValueError):
            return None

    async def set(self, key: str, value: Any, ttl: int) -> None:
        await self._run("set", lambda: self._client.set(key, json.dumps(value), ex=ttl), None)

    async def delete(self, key: str) -> None:
        await self._run("delete", lambda: self._client.delete(key), None)

    async def invalidate(self, prefix: str) -> int:
        async def _scan_delete() -> int:
            removed = 0
            batch: list[str] = []
            async for key in self._client.scan_iter(match=f"{prefix}*", count=500):
                batch.append(key)
                if len(batch) >= 500:
                    removed += await self._client.delete(*batch)
                    batch = []
            if batch:
                removed += await self._client.delete(*batch)
            return removed

        return await self._run("invalidate", _scan_delete, 0)

    async def incr(self, key: str, ttl: int) -> int | None:
        async def _incr() -> int:
            value = await self._client.incr(key)
            if value == 1:
                await self._client.expire(key, ttl)
            return int(value)

        return await self._run("incr", _incr, None)

    async def ping(self) -> bool:
        return bool(await self._run("ping", lambda: self._client.ping(), False))

    async def close(self) -> None:
        try:
            await self._client.aclose()
        except Exception:
            logger.debug("redis close failed", exc_info=True)


def build_cache(redis_url: str | None, timeout: float = 0.5) -> CacheManager:
    return RedisCache.from_url(redis_url, timeout) if redis_url else InMemoryCache()
