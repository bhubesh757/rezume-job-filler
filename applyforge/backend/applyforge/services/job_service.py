"""Job intake: canonical URL + hash, JD cache (24h), per-user job rows."""

from __future__ import annotations

import hashlib
from dataclasses import dataclass
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..cache import TTL_JD, CacheManager, jd_key
from ..models import Job
from ..schemas import JobIn

TRACKING_PARAMS = {
    "gclid",
    "fbclid",
    "msclkid",
    "dclid",
    "yclid",
    "mc_cid",
    "mc_eid",
    "_hsenc",
    "_hsmi",
    "igshid",
    "ref",
    "ref_src",
    "refid",
    "trk",
    "trkinfo",
    "trackingid",
    "lipi",
    "src",
    "source",
    "sourcetype",
    "si",
    "spm",
    "cmpid",
    "campaign",
    "gh_src",
    "lever-source",
    "lever-origin",
    "lever-source[]",
    "_ga",
    "_gl",
    "share_id",
    "sharedid",
    "originalsubdomain",
    "eid",
    "currentjobid",
    "position",
    "pagenum",
    "searchid",
    "from",
    "xid",
    "src_type",
    "rcid",
    "jrtk",
    "tk",
}
TRACKING_PREFIXES = ("utm_", "pk_", "hsa_", "mtm_", "_bta", "ga_")
DEFAULT_PORTS = {"http": "80", "https": "443"}


def canonicalize_url(url: str) -> str:
    """Lower-case scheme/host, drop default port, fragment, tracking params and trailing slash; sort the rest."""
    parts = urlsplit(url.strip())
    scheme = (parts.scheme or "https").lower()
    host = (parts.hostname or "").lower()
    if host.startswith("www."):
        host = host[4:]
    port = parts.port
    netloc = host if port is None or str(port) == DEFAULT_PORTS.get(scheme) else f"{host}:{port}"
    query = [
        (k, v)
        for k, v in parse_qsl(parts.query, keep_blank_values=False)
        if k.lower() not in TRACKING_PARAMS and not k.lower().startswith(TRACKING_PREFIXES)
    ]
    query.sort()
    path = parts.path or "/"
    if len(path) > 1:
        path = path.rstrip("/")
    return urlunsplit((scheme, netloc, path, urlencode(query), ""))


def url_hash(url: str) -> str:
    return hashlib.sha256(canonicalize_url(url).encode()).hexdigest()


@dataclass
class JobResult:
    job: Job
    cached: bool


class JobService:
    def __init__(self, session: AsyncSession, cache: CacheManager):
        self.session = session
        self.cache = cache

    async def upsert(self, user_id: str, data: JobIn) -> JobResult:
        canonical = canonicalize_url(data.url)
        digest = hashlib.sha256(canonical.encode()).hexdigest()
        cached_jd = await self.cache.get(jd_key(digest))
        cached = cached_jd is not None
        description = data.description or (cached_jd or {}).get("description", "")
        job = await self.session.scalar(select(Job).where(Job.user_id == user_id, Job.url_hash == digest))
        if job is None:
            job = Job(user_id=user_id, url=canonical, url_hash=digest)
            self.session.add(job)
        job.title = data.title or job.title or (cached_jd or {}).get("title", "")
        job.company = data.company or job.company or (cached_jd or {}).get("company", "")
        job.location = data.location or job.location or (cached_jd or {}).get("location", "")
        job.description = description or job.description or ""
        job.platform = data.platform or job.platform or "generic"
        await self.session.commit()
        await self.session.refresh(job)
        if not cached or (data.description and data.description != cached_jd.get("description")):
            await self.cache.set(
                jd_key(digest),
                {
                    "title": job.title,
                    "company": job.company,
                    "location": job.location,
                    "description": job.description,
                    "platform": job.platform,
                },
                TTL_JD,
            )
        return JobResult(job, cached)

    async def get(self, user_id: str, job_id: str) -> Job | None:
        return await self.session.scalar(select(Job).where(Job.id == job_id, Job.user_id == user_id))
