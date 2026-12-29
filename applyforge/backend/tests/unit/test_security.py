from datetime import UTC, datetime, timedelta

import jwt
import pytest
from cryptography.fernet import Fernet

from applyforge.security import (
    AuthError,
    DecryptionError,
    SecretBox,
    create_access_token,
    hash_password,
    redact,
    verify_access_token,
    verify_password,
)

SECRET = "s" * 40


def test_scrypt_hash_roundtrip_and_salt():
    h1, h2 = hash_password("correct-horse"), hash_password("correct-horse")
    assert h1 != h2 and h1.startswith("scrypt$")
    assert verify_password("correct-horse", h1)
    assert not verify_password("wrong", h1)


@pytest.mark.parametrize("stored", ["", "bcrypt$x", "scrypt$a$b$c$d$e", "scrypt$16384$8$1$!!$!!"])
def test_verify_rejects_malformed(stored):
    assert not verify_password("x", stored)


def test_jwt_roundtrip_and_claims():
    token = create_access_token("user-1", SECRET, 60)
    claims = verify_access_token(token, SECRET)
    assert claims["sub"] == "user-1" and claims["typ"] == "access" and claims["iss"] == "applyforge"
    assert jwt.get_unverified_header(token)["alg"] == "HS256"


def test_jwt_expired_wrong_key_wrong_type():
    old = create_access_token("u", SECRET, 60, now=datetime.now(UTC) - timedelta(hours=2))
    with pytest.raises(AuthError):
        verify_access_token(old, SECRET)
    with pytest.raises(AuthError):
        verify_access_token(create_access_token("u", SECRET, 60), "other" * 10)
    refresh = jwt.encode(
        {
            "sub": "u",
            "iss": "applyforge",
            "iat": datetime.now(UTC),
            "exp": datetime.now(UTC) + timedelta(minutes=5),
            "typ": "refresh",
        },
        SECRET,
        algorithm="HS256",
    )
    with pytest.raises(AuthError):
        verify_access_token(refresh, SECRET)
    none_alg = jwt.encode({"sub": "u"}, key="", algorithm="none")
    with pytest.raises(AuthError):
        verify_access_token(none_alg, SECRET)


def test_fernet_box():
    box = SecretBox(Fernet.generate_key())
    token = box.encrypt("sk-live-abc")
    assert "sk-live" not in token and box.decrypt(token) == "sk-live-abc"
    with pytest.raises(DecryptionError):
        SecretBox(Fernet.generate_key()).decrypt(token)
    with pytest.raises(DecryptionError):
        box.decrypt("garbage")


@pytest.mark.parametrize(
    ("text", "leak", "mask"),
    [
        ("mail asha.verma@example.com now", "asha.verma@example.com", "[EMAIL]"),
        ("call +91 98765 43210", "98765 43210", "[PHONE]"),
        ("call 9876543210", "9876543210", "[PHONE]"),
        ("PAN ABCDE1234F", "ABCDE1234F", "[PAN]"),
        ("aadhaar 1234 5678 9012", "1234 5678 9012", "[AADHAAR]"),
        ("Authorization: Bearer abc.def.ghi", "abc.def.ghi", "Bearer [REDACTED]"),
        ("password=hunter22", "hunter22", "[REDACTED]"),
    ],
)
def test_redact_masks_pii(text, leak, mask):
    out = redact(text)
    assert leak not in out and mask in out


def test_redact_keeps_harmless_numbers_and_recurses():
    assert redact("worked 2019-2022, id 12345") == "worked 2019-2022, id 12345"
    out = redact({"api_key": "k", "nested": [{"email": "a@b.co"}], "n": 3})
    assert out == {"api_key": "[REDACTED]", "nested": [{"email": "[EMAIL]"}], "n": 3}
    assert redact(("a@b.co",)) == ["[EMAIL]"]
