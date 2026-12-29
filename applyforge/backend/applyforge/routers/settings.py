from __future__ import annotations

from fastapi import APIRouter, Depends, Request, Response, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..db import get_session
from ..deps import rate_limited_user, request_id
from ..models import ApiKey, User
from ..schemas import LLMKeyIn
from ..security import SecretBox
from ..services.audit import AuditLogWriter

router = APIRouter(prefix="/v1/settings", tags=["settings"])


@router.put("/llm-key", status_code=status.HTTP_204_NO_CONTENT)
async def put_llm_key(
    body: LLMKeyIn, request: Request, user: User = Depends(rate_limited_user), session: AsyncSession = Depends(get_session)
) -> Response:
    box = SecretBox(request.app.state.settings.fernet_key_value)
    row = await session.scalar(select(ApiKey).where(ApiKey.user_id == user.id, ApiKey.provider == body.provider))
    if row is None:
        session.add(ApiKey(user_id=user.id, provider=body.provider, encrypted_key=box.encrypt(body.api_key)))
    else:
        row.encrypted_key = box.encrypt(body.api_key)
    AuditLogWriter(session, request_id(request)).record("settings.llm_key", user.id, "api_key", body.provider)
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
