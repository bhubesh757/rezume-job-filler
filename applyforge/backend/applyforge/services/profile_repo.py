"""CandidateProfileRepository: one JSON profile per user."""

from __future__ import annotations

from sqlalchemy.ext.asyncio import AsyncSession

from ..models import CandidateProfileRow
from ..schemas import CandidateProfile


class CandidateProfileRepository:
    def __init__(self, session: AsyncSession):
        self.session = session

    async def get(self, user_id: str) -> CandidateProfile:
        row = await self.session.get(CandidateProfileRow, user_id)
        return CandidateProfile.model_validate(row.data) if row else CandidateProfile()

    async def put(self, user_id: str, profile: CandidateProfile) -> CandidateProfile:
        row = await self.session.get(CandidateProfileRow, user_id)
        data = profile.model_dump(mode="json")
        if row is None:
            self.session.add(CandidateProfileRow(user_id=user_id, data=data))
        else:
            row.data = data
        await self.session.commit()
        return profile
