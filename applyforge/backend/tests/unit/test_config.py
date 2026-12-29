import pytest
from pydantic import ValidationError

from applyforge.config import DEV_JWT_SECRET, Settings


def test_defaults_and_dev_warning():
    with pytest.warns(UserWarning, match="INSECURE"):
        s = Settings(_env_file=None)
    assert s.database_url.startswith("sqlite+aiosqlite")
    assert s.rate_limit_per_min == 60 and s.llm_provider == "stub" and s.jwt_secret_value == DEV_JWT_SECRET
    assert len(s.fernet_key_value) == 44


def test_prod_requires_secrets():
    with pytest.raises(ValidationError, match="JWT_SECRET"):
        Settings(app_env="prod", _env_file=None)
    with pytest.raises(ValidationError, match="FERNET_KEY"):
        Settings(app_env="prod", jwt_secret="y" * 40, _env_file=None)
    ok = Settings(app_env="prod", jwt_secret="y" * 40, fernet_key="k" * 44, _env_file=None)
    assert ok.fernet_key_value == b"k" * 44


EXT_A = "abcdefghijklmnopabcdefghijklmnop"
EXT_B = "ponmlkjihgfedcbaponmlkjihgfedcba"


def test_env_parsing(monkeypatch):
    monkeypatch.setenv("CORS_ORIGINS", "https://app.example.com, http://a.test")
    monkeypatch.setenv("CORS_EXTENSION_IDS", f" {EXT_A} ,{EXT_B}")
    monkeypatch.setenv("REDIS_URL", " ")
    monkeypatch.setenv("JWT_SECRET", "z" * 40)
    s = Settings(_env_file=None)
    assert s.cors_origins == ["https://app.example.com", "http://a.test"] and s.redis_url is None
    assert s.cors_extension_ids == [EXT_A, EXT_B]
    monkeypatch.setenv("CORS_ORIGINS", '["http://a.test"]')
    monkeypatch.setenv("CORS_EXTENSION_IDS", "")
    s = Settings(_env_file=None)
    assert s.cors_origins == ["http://a.test"] and s.cors_extension_ids == []


def test_cors_is_an_explicit_allowlist():
    s = Settings(jwt_secret="z" * 40, cors_extension_ids=[EXT_A], _env_file=None)
    origins = s.allowed_origins()
    assert f"chrome-extension://{EXT_A}" in origins
    assert {"http://localhost:5173", "http://127.0.0.1:5173"} <= set(origins)  # dev origins outside prod
    assert not any("*" in o for o in origins)
    assert f"chrome-extension://{EXT_B}" not in origins
    # no extension id configured: no extension origin at all (the old default allowed every extension)
    assert not any(o.startswith("chrome-extension://") for o in Settings(jwt_secret="z" * 40, _env_file=None).allowed_origins())


def test_cors_prod_has_no_dev_origins():
    s = Settings(app_env="prod", jwt_secret="y" * 40, fernet_key="k" * 44, cors_extension_ids=[EXT_A], _env_file=None)
    assert s.allowed_origins() == [f"chrome-extension://{EXT_A}"]


@pytest.mark.parametrize("bad", [["*"], ["chrome-extension://*"], ["https://*.example.com"]])
def test_cors_rejects_wildcard_origins(bad):
    with pytest.raises(ValidationError, match="wildcard"):
        Settings(jwt_secret="z" * 40, cors_origins=bad, _env_file=None)


@pytest.mark.parametrize("bad", ["*", "chrome-extension://" + EXT_A, "ABCDEFGHIJKLMNOPABCDEFGHIJKLMNOP", "abc", "q" * 32])
def test_cors_rejects_bad_extension_ids(bad):
    with pytest.raises(ValidationError, match="CORS_EXTENSION_IDS"):
        Settings(jwt_secret="z" * 40, cors_extension_ids=[bad], _env_file=None)
