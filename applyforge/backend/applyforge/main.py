"""FastAPI application factory."""

from __future__ import annotations

import logging
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from . import __version__
from .ai.llm import build_provider
from .cache import CacheManager, build_cache
from .config import Settings, get_settings
from .db import Database
from .logging_config import configure_logging
from .metrics import Metrics
from .middleware import RequestContextMiddleware
from .ratelimit import RateLimiter
from .routers import account, answers, applications, auth, forms, health, jobs, profile, resumes, writing
from .routers import settings as settings_router

logger = logging.getLogger("applyforge")
MAX_BODY_BYTES = 6 * 1024 * 1024


def create_app(
    settings: Settings | None = None,
    *,
    cache: CacheManager | None = None,
    llm_factory: Callable[..., Any] | None = None,
    clock: Callable[[], float] | None = None,
) -> FastAPI:
    settings = settings or get_settings()
    configure_logging(settings.log_level)
    metrics = Metrics()

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        db = Database(settings.database_url)
        if settings.auto_create_tables:
            await db.create_all()
        app.state.db = db
        owned_cache = cache is None
        app.state.cache = cache or build_cache(settings.redis_url, settings.cache_timeout_seconds)
        limiter_kwargs = {"clock": clock} if clock else {}
        app.state.rate_limiter = RateLimiter(app.state.cache, settings.rate_limit_per_min, **limiter_kwargs)
        logger.info(
            "startup", extra={"env": settings.app_env, "cache": app.state.cache.name, "llm_provider": settings.llm_provider}
        )
        try:
            yield
        finally:
            if owned_cache:
                await app.state.cache.close()
            await db.dispose()

    app = FastAPI(
        title="ApplyForge API",
        version=__version__,
        lifespan=lifespan,
        docs_url="/docs" if settings.app_env != "prod" else None,
        redoc_url=None,
    )
    app.state.settings = settings
    app.state.metrics = metrics
    app.state.llm_factory = llm_factory or build_provider

    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.allowed_origins(),
        allow_credentials=False,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type", "X-Request-ID"],
        expose_headers=["X-Request-ID", "Retry-After"],
    )
    app.add_middleware(RequestContextMiddleware, metrics=metrics)

    @app.middleware("http")
    async def body_limit(request: Request, call_next):  # type: ignore[no-untyped-def]
        length = request.headers.get("content-length")
        if length and length.isdigit() and int(length) > MAX_BODY_BYTES:
            return JSONResponse(status_code=413, content={"detail": "request body too large"})
        return await call_next(request)

    @app.exception_handler(RequestValidationError)
    async def validation_error(_: Request, exc: RequestValidationError) -> JSONResponse:
        errors = [{k: v for k, v in e.items() if k in {"loc", "msg", "type"}} for e in exc.errors()]
        return JSONResponse(status_code=422, content={"detail": errors})

    @app.exception_handler(Exception)
    async def unhandled(_: Request, exc: Exception) -> JSONResponse:
        logger.error("unhandled error", extra={"error": type(exc).__name__}, exc_info=exc)
        return JSONResponse(status_code=500, content={"detail": "internal error"})

    for module in (health, auth, profile, resumes, jobs, forms, answers, applications, settings_router, writing, account):
        app.include_router(module.router)
    return app


def get_app() -> FastAPI:  # uvicorn applyforge.main:get_app --factory
    return create_app()
