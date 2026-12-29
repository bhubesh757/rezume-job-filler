from __future__ import annotations

from fastapi import APIRouter, Depends, Request
from sqlalchemy.ext.asyncio import AsyncSession

from ..db import get_session
from ..deps import rate_limited_user, request_id, resolve_llm
from ..models import User
from ..schemas import MapIn, MapOut, ValidateIn, ValidateOut
from ..services.adapters import AdapterRegistry, detect_platform
from ..services.audit import AuditLogWriter
from ..services.field_classifier import FieldClassifier
from ..services.mapper import AIFieldMapper
from ..services.profile_repo import CandidateProfileRepository
from ..services.templates import TemplateStore
from ..services.validation import ValidationEngine

router = APIRouter(prefix="/v1", tags=["forms"])


@router.post("/forms/map", response_model=MapOut)
async def map_form(
    body: MapIn, request: Request, user: User = Depends(rate_limited_user), session: AsyncSession = Depends(get_session)
) -> MapOut:
    platform = detect_platform(body.url, body.platform) if body.url else (body.platform or "generic").lower()
    await AdapterRegistry(request.app.state.cache).get(platform)
    profile = await CandidateProfileRepository(session).get(user.id)
    llm = await resolve_llm(request, user, session)
    templates = TemplateStore(request.app.state.cache, session)
    mapper = AIFieldMapper(FieldClassifier(), templates, llm.provider, llm.timeout)
    mappings, template_hit = await mapper.map_fields(platform, body.fields, profile)
    for m in mappings:
        request.app.state.metrics.mappings.labels(m.source).inc()
    AuditLogWriter(session, request_id(request)).record(
        "forms.map",
        user.id,
        "form",
        "",
        {
            "platform": platform,
            "fields": len(body.fields),
            "needs_review": sum(m.needs_review for m in mappings),
            "template_hit": template_hit,
        },
    )
    await session.commit()
    return MapOut(mappings=mappings, template_hit=template_hit)


@router.post("/validate", response_model=ValidateOut)
async def validate(body: ValidateIn, user: User = Depends(rate_limited_user)) -> ValidateOut:
    issues = ValidationEngine().validate(body.fields, body.values)
    return ValidateOut(ok=not any(i.severity == "error" for i in issues), issues=issues)
