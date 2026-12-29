from __future__ import annotations

import hashlib

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.datastructures import UploadFile

from ..cache import TTL_RESUME_PARSE, resume_parse_key
from ..db import get_session
from ..deps import rate_limited_user, request_id
from ..models import Resume, User
from ..schemas import ParsedResume, ResumeOut, ResumeSummary, ResumeTextIn
from ..services.audit import AuditLogWriter
from ..services.resume_parser import ResumeFormatError, ResumeParser, parse_resume_text

router = APIRouter(prefix="/v1/resumes", tags=["resumes"])


@router.post("", status_code=status.HTTP_201_CREATED, response_model=ResumeOut)
async def upload_resume(
    request: Request, user: User = Depends(rate_limited_user), session: AsyncSession = Depends(get_session)
) -> ResumeOut:
    settings = request.app.state.settings
    ctype = request.headers.get("content-type", "")
    if ctype.startswith("multipart/form-data"):
        form = await request.form(max_files=1, max_fields=5)
        upload = form.get("file")
        if not isinstance(upload, UploadFile):
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, detail="multipart field 'file' is required")
        data = await upload.read(settings.max_upload_bytes + 1)
        if len(data) > settings.max_upload_bytes:
            raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, detail="file too large")
        if not data:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, detail="empty file")
        filename, content_type = (upload.filename or "resume")[:255], (upload.content_type or "")[:100]
        try:
            text, _ = ResumeParser().parse_bytes(data, filename, content_type)
        except ResumeFormatError as error:
            raise HTTPException(status.HTTP_415_UNSUPPORTED_MEDIA_TYPE, detail=str(error)) from None
    else:
        try:
            body = ResumeTextIn.model_validate_json(await request.body())
        except ValidationError as error:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT, detail=error.errors(include_url=False, include_input=False)
            ) from None
        text, filename, content_type = body.text, body.filename, "text/plain"
    digest = hashlib.sha256(text.encode()).hexdigest()
    cache = request.app.state.cache

    async def parse() -> dict:
        return parse_resume_text(text).model_dump()

    parsed_dict, hit = await cache.get_or_set(resume_parse_key(digest), TTL_RESUME_PARSE, parse)
    request.app.state.metrics.cache.labels("resume_parse", "hit" if hit else "miss").inc()
    parsed = ParsedResume.model_validate(parsed_dict)
    resume = Resume(user_id=user.id, filename=filename, content_type=content_type, sha256=digest, parsed=parsed.model_dump())
    session.add(resume)
    await session.flush()
    AuditLogWriter(session, request_id(request)).record(
        "resume.upload", user.id, "resume", resume.id, {"content_type": content_type, "skills": len(parsed.skills)}
    )
    await session.commit()
    return ResumeOut(resume_id=resume.id, parsed=parsed)


@router.get("", response_model=list[ResumeSummary])
async def list_resumes(
    user: User = Depends(rate_limited_user), session: AsyncSession = Depends(get_session)
) -> list[ResumeSummary]:
    rows = await session.scalars(select(Resume).where(Resume.user_id == user.id).order_by(Resume.created_at.desc()))
    return [ResumeSummary(resume_id=r.id, filename=r.filename, created_at=r.created_at) for r in rows]


@router.delete("/{resume_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_resume(
    resume_id: str, request: Request, user: User = Depends(rate_limited_user), session: AsyncSession = Depends(get_session)
) -> Response:
    resume = await session.get(Resume, resume_id)
    if resume is None or resume.user_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="resume not found")
    await request.app.state.cache.delete(resume_parse_key(resume.sha256))
    await session.delete(resume)
    AuditLogWriter(session, request_id(request)).record("resume.delete", user.id, "resume", resume_id)
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
