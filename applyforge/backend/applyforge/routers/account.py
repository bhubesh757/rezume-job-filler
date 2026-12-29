"""Delete my account and everything stored for it."""

from __future__ import annotations

from fastapi import APIRouter, Depends, Request, Response, status
from sqlalchemy import delete
from sqlalchemy.ext.asyncio import AsyncSession

from ..db import get_session
from ..deps import rate_limited_user, request_id
from ..models import Answer, ApiKey, Application, CandidateProfileRow, Job, Resume, User
from ..services.audit import AuditLogWriter

router = APIRouter(prefix="/v1", tags=["account"])


@router.delete("/account", status_code=status.HTTP_204_NO_CONTENT)
async def delete_account(
    request: Request, user: User = Depends(rate_limited_user), session: AsyncSession = Depends(get_session)
) -> Response:
    user_id = user.id
    for model in (Answer, ApiKey, Application, Job, Resume, CandidateProfileRow):
        await session.execute(delete(model).where(model.user_id == user_id))
    await session.execute(delete(User).where(User.id == user_id))
    # The audit trail keeps its entries, with no personal data in them.
    AuditLogWriter(session, request_id(request)).record("account.delete", user_id, "user", user_id)
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
