"""Profile <-> job skills overlap."""

from __future__ import annotations

import re

from ..schemas import MatchOut
from .skills_vocab import extract_skills, normalize_skill


class Matcher:
    def match(self, profile_skills: list[str], job_text: str) -> MatchOut:
        required = extract_skills(job_text)
        have = {normalize_skill(s).lower() for s in profile_skills if s.strip()}
        # A profile skill that is not in the vocabulary still counts when it is written in the JD.
        lowered = (job_text or "").lower()
        extra = [
            normalize_skill(s)
            for s in profile_skills
            if s.strip()
            and normalize_skill(s) not in required
            and len(s.strip()) > 2
            and re.search(rf"(?<![\w]){re.escape(s.strip().lower())}(?![\w])", lowered)
        ]
        required += [s for s in extra if s not in required]
        if not required:
            return MatchOut(score=0, matched=[], missing=[])
        matched = [s for s in required if s.lower() in have]
        missing = [s for s in required if s.lower() not in have]
        return MatchOut(score=round(100 * len(matched) / len(required)), matched=matched, missing=missing)
