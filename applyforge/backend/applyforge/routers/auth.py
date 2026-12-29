from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from ..db import get_session
from ..deps import rate_limited_ip, request_id
from ..models import User
from ..schemas import Credentials, RegisterOut, TokenOut
from ..security import create_access_token, hash_password, verify_password
from ..services.audit import AuditLogWriter

router = APIRouter(prefix="/v1/auth", tags=["auth"], dependencies=[Depends(rate_limited_ip)])
_DUMMY_HASH = hash_password("timing-equaliser-not-a-password")


@router.post("/register", status_code=status.HTTP_201_CREATED, response_model=RegisterOut)
async def register(body: Credentials, request: Request, session: AsyncSession = Depends(get_session)) -> RegisterOut:
    if await session.scalar(select(User.id).where(User.email == body.email)):
        raise HTTPException(status.HTTP_409_CONFLICT, detail="email already registered")
    user = User(email=body.email, password_hash=hash_password(body.password))
    session.add(user)
    try:
        await session.flush()
    except IntegrityError:
        await session.rollback()
        raise HTTPException(status.HTTP_409_CONFLICT, detail="email already registered") from None
    AuditLogWriter(session, request_id(request)).record("auth.register", user.id, "user", user.id)
    await session.commit()
    return RegisterOut(user_id=user.id)


@router.post("/token", response_model=TokenOut)
async def token(body: Credentials, request: Request, session: AsyncSession = Depends(get_session)) -> TokenOut:
    user = await session.scalar(select(User).where(User.email == body.email))
    ok = verify_password(body.password, user.password_hash if user else _DUMMY_HASH)
    if user is None or not ok:
        AuditLogWriter(session, request_id(request)).record("auth.login_failed", None, "user", "", {"reason": "bad credentials"})
        await session.commit()
        raise HTTPException(
            status.HTTP_401_UNAUTHORIZED, detail="invalid email or password", headers={"WWW-Authenticate": "Bearer"}
        )
    settings = request.app.state.settings
    access = create_access_token(user.id, settings.jwt_secret_value, settings.jwt_ttl_seconds, settings.jwt_issuer)
    return TokenOut(access_token=access, expires_in=settings.jwt_ttl_seconds)
