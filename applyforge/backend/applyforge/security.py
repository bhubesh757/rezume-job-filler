"""Password hashing (scrypt), JWT access tokens, Fernet encryption of stored LLM keys, PII redaction."""

from __future__ import annotations

import base64
import hashlib
import hmac
import re
import secrets
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import jwt
from cryptography.fernet import Fernet, InvalidToken

SCRYPT_N, SCRYPT_R, SCRYPT_P, SCRYPT_DKLEN = 2**14, 8, 1, 64


class AuthError(Exception):
    """Token missing, malformed, expired or signed with another key."""


class DecryptionError(Exception):
    """Stored ciphertext could not be decrypted (wrong FERNET_KEY or tampered value)."""


# ---------- passwords ----------


def hash_password(password: str, *, n: int = SCRYPT_N) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.scrypt(password.encode(), salt=salt, n=n, r=SCRYPT_R, p=SCRYPT_P, dklen=SCRYPT_DKLEN)
    b64 = base64.b64encode
    return f"scrypt${n}${SCRYPT_R}${SCRYPT_P}${b64(salt).decode()}${b64(digest).decode()}"


def verify_password(password: str, stored: str) -> bool:
    try:
        scheme, n, r, p, salt_b64, hash_b64 = stored.split("$")
        if scheme != "scrypt":
            return False
        salt, expected = base64.b64decode(salt_b64), base64.b64decode(hash_b64)
        digest = hashlib.scrypt(password.encode(), salt=salt, n=int(n), r=int(r), p=int(p), dklen=len(expected))
    except (ValueError, TypeError):
        return False
    return hmac.compare_digest(digest, expected)


# ---------- JWT ----------


def create_access_token(
    subject: str, secret: str, ttl_seconds: int, issuer: str = "applyforge", now: datetime | None = None
) -> str:
    issued = now or datetime.now(UTC)
    claims = {
        "sub": subject,
        "iss": issuer,
        "iat": issued,
        "nbf": issued,
        "exp": issued + timedelta(seconds=ttl_seconds),
        "jti": uuid.uuid4().hex,
        "typ": "access",
    }
    return jwt.encode(claims, secret, algorithm="HS256")


def verify_access_token(token: str, secret: str, issuer: str = "applyforge") -> dict[str, Any]:
    try:
        claims = jwt.decode(token, secret, algorithms=["HS256"], issuer=issuer, options={"require": ["exp", "sub", "iat", "iss"]})
    except jwt.PyJWTError as error:
        raise AuthError(type(error).__name__) from None
    if claims.get("typ") != "access":
        raise AuthError("wrong token type")
    return claims


# ---------- Fernet ----------


class SecretBox:
    def __init__(self, key: bytes):
        self._fernet = Fernet(key)

    def encrypt(self, plaintext: str) -> str:
        return self._fernet.encrypt(plaintext.encode()).decode()

    def decrypt(self, token: str) -> str:
        try:
            return self._fernet.decrypt(token.encode()).decode()
        except (InvalidToken, ValueError):
            raise DecryptionError("cannot decrypt stored secret") from None


# ---------- redaction ----------

_REDACTIONS: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"(?i)\bbearer\s+[A-Za-z0-9._~+/=-]+"), "Bearer [REDACTED]"),
    (re.compile(r"\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+"), "[JWT]"),
    (re.compile(r"(?i)\b(sk|key|api[_-]?key)[-_][A-Za-z0-9_-]{12,}"), "[API_KEY]"),
    (re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}"), "[EMAIL]"),
    (re.compile(r"\b[A-Z]{5}[0-9]{4}[A-Z]\b"), "[PAN]"),
    (re.compile(r"\b\d{4}[ -]?\d{4}[ -]?\d{4}\b"), "[AADHAAR]"),
    (re.compile(r"\b(?:password|passwd|pwd)\s*[:=]\s*\S+", re.I), "password=[REDACTED]"),
]
_PHONE = re.compile(r"(?<![\w/])\+?\d[\d ().-]{8,16}\d(?![\w/])")


def redact(value: Any) -> Any:
    """Recursively mask emails, phone numbers, PAN/Aadhaar-like ids and tokens in strings, lists and dicts."""
    if isinstance(value, str):
        out = value
        for pattern, replacement in _REDACTIONS:
            out = pattern.sub(replacement, out)
        return _PHONE.sub(_phone_sub, out)
    if isinstance(value, dict):
        return {k: ("[REDACTED]" if _secret_key(k) else redact(v)) for k, v in value.items()}
    if isinstance(value, list | tuple):
        return [redact(v) for v in value]
    return value


def _phone_sub(match: re.Match[str]) -> str:
    text = match.group(0)
    digits = sum(ch.isdigit() for ch in text)
    if 10 <= digits <= 13 and not re.fullmatch(r"\d{4}\s*-\s*\d{4}", text):
        return "[PHONE]"
    return text


def _secret_key(key: object) -> bool:
    return isinstance(key, str) and bool(re.search(r"(?i)password|secret|token|api_?key|authorization", key))


def sha256_hex(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()
