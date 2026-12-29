from __future__ import annotations

import asyncio

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, Response
from prometheus_client import CONTENT_TYPE_LATEST, generate_latest

from .. import __version__

router = APIRouter(tags=["health"])


@router.get("/healthz")
async def healthz() -> dict:
    return {"status": "ok", "version": __version__}


@router.get("/readyz")
async def readyz(request: Request) -> JSONResponse:
    settings = request.app.state.settings
    try:
        db_ok = await asyncio.wait_for(request.app.state.db.ping(), timeout=settings.db_timeout_seconds)
    except TimeoutError:
        db_ok = False
    cache = request.app.state.cache
    try:
        cache_ok = await asyncio.wait_for(cache.ping(), timeout=max(1.0, settings.cache_timeout_seconds * 4))
    except TimeoutError:
        cache_ok = False
    # The cache is an optimisation: when Redis is down requests bypass it, so readiness depends on the DB only.
    ready = db_ok
    body = {
        "status": "ready" if ready else "not_ready",
        "checks": {"database": "ok" if db_ok else "fail", "cache": "ok" if cache_ok else "degraded", "cache_backend": cache.name},
    }
    return JSONResponse(status_code=200 if ready else 503, content=body)


@router.get("/metrics")
async def metrics(request: Request) -> Response:
    return Response(generate_latest(request.app.state.metrics.registry), media_type=CONTENT_TYPE_LATEST)
