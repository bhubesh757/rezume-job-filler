"""Prometheus metrics on a per-app registry (no global state between app instances)."""

from __future__ import annotations

from prometheus_client import CollectorRegistry, Counter, Histogram


class Metrics:
    def __init__(self) -> None:
        self.registry = CollectorRegistry()
        self.requests = Counter(
            "applyforge_http_requests_total", "HTTP requests", ["method", "route", "status"], registry=self.registry
        )
        self.latency = Histogram(
            "applyforge_http_request_seconds", "HTTP request latency", ["method", "route"], registry=self.registry
        )
        self.mappings = Counter("applyforge_field_mappings_total", "Field mappings by source", ["source"], registry=self.registry)
        self.answers = Counter("applyforge_answers_total", "Generated answers", ["needs_review"], registry=self.registry)
        self.cache = Counter("applyforge_cache_lookups_total", "Cache lookups", ["kind", "result"], registry=self.registry)
        self.rate_limited = Counter("applyforge_rate_limited_total", "Requests refused with 429", registry=self.registry)
