"""Application settings (environment variables / .env), validated with pydantic-settings."""

from __future__ import annotations

import base64
import hashlib
import logging
import re
import warnings
from functools import lru_cache
from typing import Annotated, Literal

from pydantic import Field, SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict

logger = logging.getLogger("applyforge.config")

DEV_JWT_SECRET = "dev-insecure-jwt-secret-change-me-0123456789abcdef"
# Local dev UIs only; added outside APP_ENV=prod. The extension is allowed by its id (CORS_EXTENSION_IDS), never "*".
DEV_CORS_ORIGINS = ("http://localhost:5173", "http://127.0.0.1:5173")
EXTENSION_ID = re.compile(r"^[a-p]{32}$")  # Chrome extension ids: 32 letters a-p


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore", case_sensitive=False)

    app_env: Literal["dev", "test", "prod"] = "dev"
    database_url: str = "sqlite+aiosqlite:///./applyforge.db"
    redis_url: str | None = None
    auto_create_tables: bool = True
    log_level: str = "INFO"

    jwt_secret: SecretStr | None = None
    jwt_ttl_seconds: int = Field(default=3600, ge=60, le=7 * 24 * 3600)
    jwt_issuer: str = "applyforge"
    fernet_key: SecretStr | None = None

    llm_provider: Literal["stub", "gemini", "openai", "azure"] = "stub"
    llm_timeout_seconds: float = Field(default=20.0, gt=0, le=120)
    gemini_api_key: SecretStr | None = None
    gemini_model: str = "gemini-2.0-flash"
    openai_api_key: SecretStr | None = None
    openai_model: str = "gpt-4o-mini"
    azure_openai_api_key: SecretStr | None = None
    azure_openai_endpoint: str | None = None
    azure_openai_deployment: str | None = None
    azure_openai_api_version: str = "2024-06-01"

    rate_limit_per_min: int = Field(default=60, ge=1)
    cors_origins: Annotated[list[str], NoDecode] = []  # extra exact web origins (no wildcards)
    cors_extension_ids: Annotated[list[str], NoDecode] = []  # chrome-extension://<id> allowlist
    max_upload_bytes: int = 5 * 1024 * 1024
    db_timeout_seconds: float = 5.0
    cache_timeout_seconds: float = 0.5

    @field_validator("cors_origins", "cors_extension_ids", mode="before")
    @classmethod
    def _split_origins(cls, value: object) -> object:
        if isinstance(value, str):
            text = value.strip()
            if text.startswith("["):
                import json

                return json.loads(text)
            return [o.strip() for o in text.split(",") if o.strip()]
        return value

    @field_validator("cors_origins")
    @classmethod
    def _no_wildcards(cls, value: list[str]) -> list[str]:
        for origin in value:
            if "*" in origin:
                raise ValueError(f"CORS_ORIGINS must list exact origins, no wildcard: {origin!r}")
        return value

    @field_validator("cors_extension_ids")
    @classmethod
    def _extension_ids(cls, value: list[str]) -> list[str]:
        for ext_id in value:
            if not EXTENSION_ID.match(ext_id):
                raise ValueError(f"CORS_EXTENSION_IDS entries must be 32-letter extension ids (a-p): {ext_id!r}")
        return value

    @field_validator("redis_url", mode="before")
    @classmethod
    def _empty_redis(cls, value: object) -> object:
        return None if isinstance(value, str) and not value.strip() else value

    @model_validator(mode="after")
    def _check_secrets(self) -> Settings:
        if self.app_env == "prod":
            secret = self.jwt_secret.get_secret_value() if self.jwt_secret else ""
            if len(secret) < 32 or secret == DEV_JWT_SECRET:
                raise ValueError("JWT_SECRET must be set to at least 32 random characters when APP_ENV=prod")
            if not self.fernet_key:
                raise ValueError("FERNET_KEY must be set when APP_ENV=prod")
        elif not self.jwt_secret:
            msg = "JWT_SECRET is not set: using an INSECURE development secret. Never run like this in production."
            warnings.warn(msg, stacklevel=2)
            logger.warning(msg)
        return self

    @property
    def jwt_secret_value(self) -> str:
        return self.jwt_secret.get_secret_value() if self.jwt_secret else DEV_JWT_SECRET

    @property
    def fernet_key_value(self) -> bytes:
        if self.fernet_key:
            return self.fernet_key.get_secret_value().encode()
        # Dev/test only (prod requires FERNET_KEY): derive a stable key from the JWT secret.
        digest = hashlib.sha256(b"applyforge-fernet:" + self.jwt_secret_value.encode()).digest()
        return base64.urlsafe_b64encode(digest)

    def allowed_origins(self) -> list[str]:
        """Exact CORS allowlist: listed extension ids, CORS_ORIGINS, plus localhost dev UIs outside prod."""
        origins = [f"chrome-extension://{ext_id}" for ext_id in self.cors_extension_ids] + list(self.cors_origins)
        if self.app_env != "prod":
            origins += [o for o in DEV_CORS_ORIGINS if o not in origins]
        return list(dict.fromkeys(origins))


@lru_cache
def get_settings() -> Settings:
    return Settings()
