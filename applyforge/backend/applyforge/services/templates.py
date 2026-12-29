"""Map templates: platform + field signature -> FieldKey, cached 7 days (Redis) and persisted (map_templates).

A signature is a hash of the field's structure (label, name, type, options) and never contains values or PII.
"""

from __future__ import annotations

import hashlib
import json
import logging

from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from ..cache import TTL_MAP_TEMPLATE, CacheManager, template_key
from ..fieldkeys import ALL_KEYS, UNKNOWN
from ..models import MapTemplate
from ..schemas import FieldDescriptor
from .field_classifier import normalize

logger = logging.getLogger("applyforge.templates")


def field_signature(platform: str, field: FieldDescriptor) -> str:
    material = json.dumps(
        [
            platform.lower(),
            normalize(field.label),
            normalize(field.name),
            field.html_type,
            sorted(normalize(o) for o in field.options)[:50],
        ]
    )
    return hashlib.sha256(material.encode()).hexdigest()[:40]


class TemplateStore:
    def __init__(self, cache: CacheManager, session: AsyncSession | None = None):
        self.cache = cache
        self.session = session

    async def get(self, platform: str, signature: str) -> tuple[str, float] | None:
        cached = await self.cache.get(template_key(platform, signature))
        if isinstance(cached, dict) and cached.get("key") in ALL_KEYS:
            return cached["key"], float(cached.get("confidence", 0.8))
        if self.session is None:
            return None
        try:
            row = await self.session.scalar(
                select(MapTemplate).where(MapTemplate.platform == platform.lower(), MapTemplate.field_signature == signature)
            )
        except SQLAlchemyError:
            logger.warning("template lookup failed", exc_info=True)
            return None
        if row is None or row.key not in ALL_KEYS:
            return None
        row.hits += 1
        await self.cache.set(template_key(platform, signature), {"key": row.key, "confidence": row.confidence}, TTL_MAP_TEMPLATE)
        return row.key, row.confidence

    async def put(self, platform: str, signature: str, key: str, confidence: float, source: str = "llm") -> None:
        if key == UNKNOWN or key not in ALL_KEYS:
            return
        await self.cache.set(template_key(platform, signature), {"key": key, "confidence": confidence}, TTL_MAP_TEMPLATE)
        if self.session is None:
            return
        row = await self.session.scalar(
            select(MapTemplate).where(MapTemplate.platform == platform.lower(), MapTemplate.field_signature == signature)
        )
        if row is None:
            self.session.add(
                MapTemplate(
                    platform=platform.lower(), field_signature=signature, key=key, source=source, confidence=confidence, hits=0
                )
            )
        else:
            row.key, row.confidence, row.source = key, confidence, source

    async def invalidate_platform(self, platform: str) -> int:
        return await self.cache.invalidate(template_key(platform, ""))
