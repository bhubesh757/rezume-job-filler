from __future__ import annotations

from fastapi import APIRouter, Depends, Request
from sqlalchemy.ext.asyncio import AsyncSession

from ..db import get_session
from ..deps import rate_limited_user, request_id
from ..models import User
from ..schemas import CandidateProfile
from ..services.audit import AuditLogWriter
from ..services.profile_repo import CandidateProfileRepository

router = APIRouter(prefix="/v1/profile", tags=["profile"])


@router.get("", response_model=CandidateProfile)
async def get_profile(user: User = Depends(rate_limited_user), session: AsyncSession = Depends(get_session)) -> CandidateProfile:
    return await CandidateProfileRepository(session).get(user.id)


@router.put("", response_model=CandidateProfile)
async def put_profile(
    body: CandidateProfile,
    request: Request,
    user: User = Depends(rate_limited_user),
    session: AsyncSession = Depends(get_session),
) -> CandidateProfile:
    AuditLogWriter(session, request_id(request)).record(
        "profile.update", user.id, "profile", user.id, {"fields_set": sorted(body.model_fields_set)}
    )
    return await CandidateProfileRepository(session).put(user.id, body)
