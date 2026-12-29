from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.responses import JSONResponse
from sqlalchemy.ext.asyncio import AsyncSession

from ..db import get_session
from ..deps import rate_limited_user, request_id
from ..fieldkeys import ApplicationStatus
from ..models import User
from ..schemas import ApplicationIn, ApplicationOut, ApplicationPatch
from ..services.applications import ApplicationTracker, ApprovalRequired, DuplicateApplication, IllegalTransition
from ..services.audit import AuditLogWriter

router = APIRouter(prefix="/v1/applications", tags=["applications"])
APPROVAL_DETAIL = "approval required: status 'submitted' needs approved_at"


def _tracker(request: Request, session: AsyncSession) -> ApplicationTracker:
    return ApplicationTracker(session, AuditLogWriter(session, request_id(request)))


@router.post(
    "",
    status_code=status.HTTP_201_CREATED,
    response_model=ApplicationOut,
    responses={
        409: {
            "description": "duplicate",
            "content": {"application/json": {"example": {"detail": "duplicate", "existing_id": "..."}}},
        }
    },
)
async def create_application(
    body: ApplicationIn, request: Request, user: User = Depends(rate_limited_user), session: AsyncSession = Depends(get_session)
):
    try:
        result = await _tracker(request, session).create(user.id, body)
    except DuplicateApplication as dup:
        return JSONResponse(status_code=status.HTTP_409_CONFLICT, content={"detail": "duplicate", "existing_id": dup.existing_id})
    except ApprovalRequired:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, detail=APPROVAL_DETAIL) from None
    return ApplicationOut.model_validate(result.application)


@router.get("", response_model=list[ApplicationOut])
async def list_applications(
    request: Request,
    status_filter: ApplicationStatus | None = Query(None, alias="status"),
    user: User = Depends(rate_limited_user),
    session: AsyncSession = Depends(get_session),
) -> list[ApplicationOut]:
    apps = await _tracker(request, session).list(user.id, status_filter)
    return [ApplicationOut.model_validate(a) for a in apps]


@router.get("/{app_id}", response_model=ApplicationOut)
async def get_application(
    app_id: str, request: Request, user: User = Depends(rate_limited_user), session: AsyncSession = Depends(get_session)
) -> ApplicationOut:
    app = await _tracker(request, session).get(user.id, app_id)
    if app is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="application not found")
    return ApplicationOut.model_validate(app)


@router.patch(
    "/{app_id}",
    response_model=ApplicationOut,
    responses={
        409: {
            "description": "illegal status transition",
            "content": {
                "application/json": {
                    "example": {
                        "detail": "illegal status transition: submitted -> draft",
                        "from": "submitted",
                        "to": "draft",
                        "allowed": ["withdrawn"],
                    }
                }
            },
        },
        422: {"description": "status 'submitted' without approved_at, or an unknown status"},
    },
)
async def patch_application(
    app_id: str,
    body: ApplicationPatch,
    request: Request,
    user: User = Depends(rate_limited_user),
    session: AsyncSession = Depends(get_session),
) -> ApplicationOut:
    tracker = _tracker(request, session)
    app = await tracker.get(user.id, app_id)
    if app is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="application not found")
    try:
        app = await tracker.set_status(app, body.status)
    except ApprovalRequired:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, detail=APPROVAL_DETAIL) from None
    except IllegalTransition as bad:
        return JSONResponse(
            status_code=status.HTTP_409_CONFLICT,
            content={"detail": str(bad), "from": bad.current, "to": bad.target, "allowed": bad.allowed},
        )
    return ApplicationOut.model_validate(app)
