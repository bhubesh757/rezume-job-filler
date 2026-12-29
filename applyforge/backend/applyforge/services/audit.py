"""Audit log writer. Details are PII-redacted before they are stored."""

from __future__ import annotations

from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from ..models import AuditLog
from ..security import redact


class AuditLogWriter:
    def __init__(self, session: AsyncSession, request_id: str = ""):
        self.session = session
        self.request_id = request_id

    def record(
        self, action: str, user_id: str | None, entity_type: str = "", entity_id: str = "", details: dict[str, Any] | None = None
    ) -> AuditLog:
        entry = AuditLog(
            user_id=user_id,
            action=action,
            entity_type=entity_type,
            entity_id=entity_id,
            request_id=self.request_id[:64],
            details=redact(details or {}),
        )
        self.session.add(entry)
        return entry
