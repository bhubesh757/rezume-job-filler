from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from ..db import get_session
from ..deps import rate_limited_user, request_id, resolve_llm
from ..models import User
from ..schemas import CandidateProfile, CoverLetterOut, MatchIn, TailorOut
from ..services.audit import AuditLogWriter
from ..services.job_service import JobService
from ..services.profile_repo import CandidateProfileRepository
from ..services.writer import Writer, job_context

router = APIRouter(prefix="/v1", tags=["writing"])


async def _prepare(
    action: str, job_id: str, request: Request, user: User, session: AsyncSession
) -> tuple[Writer, CandidateProfile, dict[str, str]]:
    job = await JobService(session, request.app.state.cache).get(user.id, job_id)
    if job is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="job not found")
    context = job_context(job)
    profile = await CandidateProfileRepository(session).get(user.id)
    llm = await resolve_llm(request, user, session)
    AuditLogWriter(session, request_id(request)).record(action, user.id, "job", job_id, {})
    await session.commit()
    return Writer(llm.provider, llm.timeout), profile, context


@router.post("/tailor", response_model=TailorOut)
async def tailor(
    body: MatchIn, request: Request, user: User = Depends(rate_limited_user), session: AsyncSession = Depends(get_session)
) -> TailorOut:
    writer, profile, job = await _prepare("resume.tailor", body.job_id, request, user, session)
    return await writer.tailor(profile, job)


@router.post("/cover-letter", response_model=CoverLetterOut)
async def cover_letter(
    body: MatchIn, request: Request, user: User = Depends(rate_limited_user), session: AsyncSession = Depends(get_session)
) -> CoverLetterOut:
    writer, profile, job = await _prepare("cover_letter.draft", body.job_id, request, user, session)
    return await writer.cover_letter(profile, job)
