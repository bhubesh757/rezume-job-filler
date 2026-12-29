from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from ..db import get_session
from ..deps import rate_limited_user, request_id, resolve_llm
from ..models import Answer, User
from ..schemas import AnswersIn, AnswersOut
from ..security import sha256_hex
from ..services.answer_generator import AnswerGenerator
from ..services.audit import AuditLogWriter
from ..services.job_service import JobService
from ..services.profile_repo import CandidateProfileRepository

router = APIRouter(prefix="/v1", tags=["answers"])


@router.post("/answers", response_model=AnswersOut)
async def answers(
    body: AnswersIn, request: Request, user: User = Depends(rate_limited_user), session: AsyncSession = Depends(get_session)
) -> AnswersOut:
    job_ctx = None
    if body.job_id:
        job = await JobService(session, request.app.state.cache).get(user.id, body.job_id)
        if job is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, detail="job not found")
        job_ctx = {"title": job.title, "company": job.company, "description": job.description}
    profile = await CandidateProfileRepository(session).get(user.id)
    llm = await resolve_llm(request, user, session)
    generator = AnswerGenerator(llm.provider, timeout=llm.timeout)
    out = []
    for question in body.questions:
        result = await generator.answer(question, profile, job_ctx)
        out.append(result)
        session.add(
            Answer(
                user_id=user.id,
                job_id=body.job_id,
                field_id=question.field_id,
                question_hash=sha256_hex(question.label.lower()),
                text=result.text,
                confidence=result.confidence,
                needs_review=result.needs_review,
                grounding=result.grounding,
            )
        )
        request.app.state.metrics.answers.labels(str(result.needs_review).lower()).inc()
    AuditLogWriter(session, request_id(request)).record(
        "answers.generate", user.id, "job", body.job_id or "", {"questions": len(body.questions)}
    )
    await session.commit()
    return AnswersOut(answers=out)
