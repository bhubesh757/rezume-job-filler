"""FastAPI dependencies: settings, cache, current user (JWT), rate limiting, LLM resolution."""

from __future__ import annotations

import logging
from dataclasses import dataclass

from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .ai.llm import LLMProvider
from .cache import CacheManager, revoked_key
from .config import Settings
from .db import get_session
from .models import ApiKey, User
from .ratelimit import RateLimiter
from .security import AuthError, DecryptionError, SecretBox, verify_access_token

logger = logging.getLogger("applyforge.deps")
bearer = HTTPBearer(auto_error=False)


def get_settings_dep(request: Request) -> Settings:
    return request.app.state.settings


def get_cache(request: Request) -> CacheManager:
    return request.app.state.cache


def request_id(request: Request) -> str:
    return getattr(request.state, "request_id", "")


def _unauthorized(detail: str = "not authenticated") -> HTTPException:
    return HTTPException(status.HTTP_401_UNAUTHORIZED, detail=detail, headers={"WWW-Authenticate": "Bearer"})


async def current_user(
    request: Request, creds: HTTPAuthorizationCredentials | None = Depends(bearer), session: AsyncSession = Depends(get_session)
) -> User:
    if creds is None or creds.scheme.lower() != "bearer" or not creds.credentials:
        raise _unauthorized()
    settings: Settings = request.app.state.settings
    try:
        claims = verify_access_token(creds.credentials, settings.jwt_secret_value, settings.jwt_issuer)
    except AuthError:
        raise _unauthorized("invalid or expired token") from None
    if await request.app.state.cache.get(revoked_key(claims.get("jti", ""))):
        raise _unauthorized("invalid or expired token")
    request.state.claims = claims
    user = await session.get(User, claims["sub"])
    if user is None:
        raise _unauthorized("invalid or expired token")
    return user


async def rate_limited_user(request: Request, user: User = Depends(current_user)) -> User:
    limiter: RateLimiter = request.app.state.rate_limiter
    try:
        await limiter.enforce(f"user:{user.id}")
    except HTTPException:
        request.app.state.metrics.rate_limited.inc()
        raise
    return user


async def rate_limited_ip(request: Request) -> None:
    limiter: RateLimiter = request.app.state.rate_limiter
    client = request.client.host if request.client else "unknown"
    try:
        await limiter.enforce(f"ip:{client}")
    except HTTPException:
        request.app.state.metrics.rate_limited.inc()
        raise


@dataclass
class LLMContext:
    provider: LLMProvider
    timeout: float


async def resolve_llm(request: Request, user: User, session: AsyncSession) -> LLMContext:
    """User's own encrypted key for the configured provider wins over the server env key."""
    settings: Settings = request.app.state.settings
    api_key: str | None = None
    if settings.llm_provider != "stub":
        row = await session.scalar(select(ApiKey).where(ApiKey.user_id == user.id, ApiKey.provider == settings.llm_provider))
        if row is not None:
            try:
                api_key = SecretBox(settings.fernet_key_value).decrypt(row.encrypted_key)
            except DecryptionError:
                logger.warning("stored LLM key cannot be decrypted; using server key", extra={"user_id": user.id})
    return LLMContext(request.app.state.llm_factory(settings, api_key), settings.llm_timeout_seconds)
