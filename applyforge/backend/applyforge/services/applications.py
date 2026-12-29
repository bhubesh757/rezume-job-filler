"""ApplicationTracker + DuplicateApplicationDetector.

The database enforces one application per (user, canonical job URL).

* POST for a job whose row is still open (draft, filled, approved, failed, withdrawn) updates that row in place: a
  retry after a refused submit just carries the new approval. failed/withdrawn count as a new attempt.
* POST for a job whose row is submitted or unverified is a duplicate (409 with the existing id) unless
  override_duplicate=true, which re-opens the same row as a new attempt (attempt += 1).
* Fields a POST does not send (company, title, platform, form_fingerprint) keep their stored values.
* PATCH follows ALLOWED_TRANSITIONS; anything else raises IllegalTransition (HTTP 409).
* Entering 'approved' records approved_at (now, unless given); going back to draft or filled clears it, so a retry
  needs a new approval. 'submitted' always needs approved_at (ApprovalRequired, HTTP 422).
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from ..models import Application
from ..schemas import ApplicationIn
from .audit import AuditLogWriter
from .job_service import canonicalize_url, url_hash


class DuplicateApplication(Exception):
    def __init__(self, existing_id: str):
        super().__init__("duplicate")
        self.existing_id = existing_id


class ApprovalRequired(Exception):
    """submitted status needs a recorded approval (approved_at)."""


ALLOWED_TRANSITIONS: dict[str, frozenset[str]] = {
    "draft": frozenset({"filled", "approved", "withdrawn"}),
    "filled": frozenset({"approved", "draft", "withdrawn"}),
    # approved -> filled: the submit was refused before any click (token void, CAPTCHA, form changed)
    "approved": frozenset({"submitted", "unverified", "failed", "filled", "withdrawn"}),
    "unverified": frozenset({"submitted", "failed", "withdrawn"}),
    "failed": frozenset({"draft", "withdrawn"}),  # retry starts over and needs a new approval
    "submitted": frozenset({"withdrawn"}),
    "withdrawn": frozenset(),
}
DUPLICATE_STATES = frozenset({"submitted", "unverified"})
NEW_ATTEMPT_STATES = frozenset({"failed", "withdrawn"})
UNAPPROVED_STATES = frozenset({"draft", "filled"})


class IllegalTransition(Exception):
    def __init__(self, current: str, target: str):
        super().__init__(f"illegal status transition: {current} -> {target}")
        self.current = current
        self.target = target
        self.allowed = sorted(ALLOWED_TRANSITIONS.get(current, frozenset()))


class DuplicateApplicationDetector:
    def __init__(self, session: AsyncSession):
        self.session = session

    async def find(self, user_id: str, job_url: str) -> Application | None:
        return await self.session.scalar(
            select(Application).where(Application.user_id == user_id, Application.job_url_hash == url_hash(job_url))
        )


@dataclass
class CreateResult:
    application: Application
    overridden: bool


class ApplicationTracker:
    def __init__(self, session: AsyncSession, audit: AuditLogWriter):
        self.session = session
        self.audit = audit
        self.detector = DuplicateApplicationDetector(session)

    async def create(self, user_id: str, data: ApplicationIn, *, _raced: bool = False) -> CreateResult:
        if data.status == "submitted" and data.approved_at is None:
            raise ApprovalRequired
        existing = await self.detector.find(user_id, data.job_url)
        if existing is not None:
            previous = existing.status
            if previous in DUPLICATE_STATES:
                if not data.override_duplicate:
                    raise DuplicateApplication(existing.id)
                existing.attempt += 1
                action = "application.override_duplicate"
            else:
                if previous in NEW_ATTEMPT_STATES:
                    existing.attempt += 1
                action = "application.update"
            self._apply(existing, data)
            self.audit.record(
                action,
                user_id,
                "application",
                existing.id,
                {"previous_status": previous, "status": existing.status, "attempt": existing.attempt},
            )
            await self.session.commit()
            await self.session.refresh(existing)
            return CreateResult(existing, action == "application.override_duplicate")
        app = Application(user_id=user_id, job_url=canonicalize_url(data.job_url), job_url_hash=url_hash(data.job_url))
        self._apply(app, data)
        self.session.add(app)
        try:
            await self.session.flush()
        except IntegrityError:
            await self.session.rollback()
            raced = await self.detector.find(user_id, data.job_url)
            if raced is not None and raced.status not in DUPLICATE_STATES and not _raced:
                return await self.create(user_id, data, _raced=True)  # lost the insert race: update that open row
            raise DuplicateApplication(raced.id if raced else "") from None
        self.audit.record(
            "application.create", user_id, "application", app.id, {"status": data.status, "platform": data.platform}
        )
        await self.session.commit()
        await self.session.refresh(app)
        return CreateResult(app, False)

    @staticmethod
    def _apply(app: Application, data: ApplicationIn) -> None:
        """Partial update: only the descriptive fields the request sent are written (a new row gets the defaults)."""
        sent = data.model_fields_set
        new_row = app.id is None
        for name in ("company", "title", "platform", "form_fingerprint"):
            if new_row or name in sent:
                setattr(app, name, getattr(data, name))
        app.status = data.status
        ApplicationTracker._set_approval(app, data.approved_at)

    @staticmethod
    def _set_approval(app: Application, given: datetime | None) -> None:
        if app.status in UNAPPROVED_STATES:
            app.approved_at = None
        elif given is not None:
            app.approved_at = given
        elif app.status == "approved":
            app.approved_at = datetime.now(UTC)

    async def list(self, user_id: str, status: str | None = None) -> list[Application]:
        query = select(Application).where(Application.user_id == user_id)
        if status:
            query = query.where(Application.status == status)
        return list((await self.session.scalars(query.order_by(Application.created_at.desc()))).all())

    async def get(self, user_id: str, app_id: str) -> Application | None:
        return await self.session.scalar(select(Application).where(Application.id == app_id, Application.user_id == user_id))

    async def set_status(self, app: Application, status: str) -> Application:
        if status == "submitted" and app.approved_at is None:
            raise ApprovalRequired
        previous = app.status
        if status == previous:
            return app
        if status not in ALLOWED_TRANSITIONS.get(previous, frozenset()):
            raise IllegalTransition(previous, status)
        app.status = status
        if status == "approved":
            app.approved_at = datetime.now(UTC)
        elif status in UNAPPROVED_STATES:
            app.approved_at = None
        self.audit.record("application.status", app.user_id, "application", app.id, {"from": previous, "to": status})
        await self.session.commit()
        await self.session.refresh(app)
        return app
