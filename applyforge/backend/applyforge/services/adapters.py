"""Platform adapters: detect the ATS / job portal from a URL and expose its naming conventions (cached 1h)."""

from __future__ import annotations

from typing import Any
from urllib.parse import urlsplit

from ..cache import TTL_ADAPTER, CacheManager, adapter_key

ADAPTERS: dict[str, dict[str, Any]] = {
    "workday": {"hosts": ["myworkdayjobs.com", "workday.com"], "name_style": "section_camelCase", "multi_step": True},
    "greenhouse": {"hosts": ["greenhouse.io"], "name_style": "job_application[field]", "multi_step": False},
    "lever": {"hosts": ["lever.co"], "name_style": "flat (name, email, org, urls[...])", "multi_step": False},
    "ashby": {"hosts": ["ashbyhq.com"], "name_style": "uuid", "multi_step": False},
    "smartrecruiters": {"hosts": ["smartrecruiters.com"], "name_style": "camelCase", "multi_step": True},
    "icims": {"hosts": ["icims.com"], "name_style": "prefixed", "multi_step": True},
    "naukri": {"hosts": ["naukri.com"], "name_style": "portal", "multi_step": False},
    "foundit": {"hosts": ["foundit.in", "monsterindia.com"], "name_style": "portal", "multi_step": False},
    "instahyre": {"hosts": ["instahyre.com"], "name_style": "portal", "multi_step": False},
    "linkedin": {"hosts": ["linkedin.com"], "name_style": "easy_apply", "multi_step": True},
    "indeed": {"hosts": ["indeed.com", "indeed.co.in"], "name_style": "portal", "multi_step": True},
    "generic": {"hosts": [], "name_style": "unknown", "multi_step": False},
}


def detect_platform(url: str, declared: str = "") -> str:
    declared = (declared or "").strip().lower()
    if declared in ADAPTERS and declared != "generic":
        return declared
    host = (urlsplit(url).hostname or "").lower()
    for name, adapter in ADAPTERS.items():
        if any(host == h or host.endswith("." + h) for h in adapter["hosts"]):
            return name
    return declared or "generic"


class AdapterRegistry:
    def __init__(self, cache: CacheManager):
        self.cache = cache

    async def get(self, platform: str) -> dict[str, Any]:
        name = platform.lower() if platform.lower() in ADAPTERS else "generic"

        async def load() -> dict[str, Any]:
            return {"platform": name, **ADAPTERS[name]}

        value, _ = await self.cache.get_or_set(adapter_key(name), TTL_ADAPTER, load)
        return value
