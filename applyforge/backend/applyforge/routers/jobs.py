from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from ..db import get_session
from ..deps import rate_limited_user
from ..models import User
from ..schemas import JobIn, JobOut, MatchIn, MatchOut
from ..services.adapters import detect_platform
from ..services.job_service import JobService
from ..services.matcher import Matcher
from ..services.profile_repo import CandidateProfileRepository

router = APIRouter(prefix="/v1", tags=["jobs"])


@router.post("/jobs", response_model=JobOut)
async def create_job(
    body: JobIn, request: Request, user: User = Depends(rate_limited_user), session: AsyncSession = Depends(get_session)
) -> JobOut:
    body = body.model_copy(update={"platform": detect_platform(body.url, body.platform)})
    result = await JobService(session, request.app.state.cache).upsert(user.id, body)
    request.app.state.metrics.cache.labels("jd", "hit" if result.cached else "miss").inc()
    return JobOut(job_id=result.job.id, job_url_hash=result.job.url_hash, cached=result.cached)


@router.post("/match", response_model=MatchOut)
async def match(
    body: MatchIn, request: Request, user: User = Depends(rate_limited_user), session: AsyncSession = Depends(get_session)
) -> MatchOut:
    job = await JobService(session, request.app.state.cache).get(user.id, body.job_id)
    if job is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="job not found")
    profile = await CandidateProfileRepository(session).get(user.id)
    return Matcher().match(profile.skills, f"{job.title}\n{job.description}")
