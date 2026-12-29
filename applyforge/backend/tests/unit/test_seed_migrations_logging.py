import json
import logging
from pathlib import Path

import pytest
from alembic import command
from alembic.autogenerate import compare_metadata
from alembic.config import Config
from alembic.migration import MigrationContext
from sqlalchemy import create_engine, inspect

from applyforge.config import Settings
from applyforge.logging_config import JsonFormatter, configure_logging, request_id_var
from applyforge.models import Base
from applyforge.schemas import CandidateProfile
from applyforge.seed import main as seed_main

ROOT = Path(__file__).resolve().parents[2]


def test_example_profile_is_valid_and_synthetic():
    data = json.loads((ROOT / "seed" / "candidate_profile.example.json").read_text())
    profile = CandidateProfile.model_validate(data)
    assert profile.full_name == "Asha Verma" and profile.email.endswith("@example.com")
    assert set(profile.explicit_answers) <= {"work_authorization", "requires_sponsorship", "age_over_18"}


def test_explicit_answers_reject_non_sensitive_keys():
    with pytest.raises(ValueError, match="SENSITIVE"):
        CandidateProfile(explicit_answers={"email": "x"})


def test_seed_cli(tmp_path, monkeypatch, capsys):
    settings = Settings(app_env="test", jwt_secret="x" * 40, database_url=f"sqlite+aiosqlite:///{tmp_path}/s.db", _env_file=None)
    example = ROOT / "seed" / "candidate_profile.example.json"
    assert seed_main(["--email", "demo@example.com", "--file", str(example)], settings) == 1  # no user, no --create
    monkeypatch.setenv("SEED_PASSWORD", "seed-password-1")
    # an address that sign-in would reject must not create an account
    assert seed_main(["--email", "YOUR_EMAIL", "--file", str(example), "--create"], settings) == 1
    assert seed_main(["--email", "demo@example.com", "--file", str(example), "--create"], settings) == 0
    assert "profile loaded" in capsys.readouterr().out
    assert seed_main(["--email", "demo@example.com", "--file", str(example)], settings) == 0
    assert seed_main(["--email", "demo@example.com", "--file", str(tmp_path / "missing.json")], settings) == 2
    bad = tmp_path / "bad.json"
    bad.write_text('{"explicit_answers": {"email": "x"}}')
    assert seed_main(["--email", "demo@example.com", "--file", str(bad)], settings) == 1


def test_alembic_upgrade_matches_models(tmp_path):
    db = tmp_path / "m.db"
    cfg = Config(str(ROOT / "alembic.ini"))
    cfg.attributes["database_url"] = f"sqlite+aiosqlite:///{db}"
    cfg.attributes["configure_logger"] = False
    command.upgrade(cfg, "head")
    engine = create_engine(f"sqlite:///{db}")
    with engine.connect() as conn:
        tables = set(inspect(conn).get_table_names())
        assert {
            "users",
            "candidate_profiles",
            "resumes",
            "jobs",
            "applications",
            "map_templates",
            "answers",
            "audit_log",
            "api_keys",
        } <= tables
        uniques = {u["name"] for u in inspect(conn).get_unique_constraints("applications")}
        assert "uq_applications_user_job" in uniques
        assert compare_metadata(MigrationContext.configure(conn), Base.metadata) == []
    command.downgrade(cfg, "base")
    with engine.connect() as conn:
        assert "users" not in inspect(conn).get_table_names()
    engine.dispose()


def test_json_formatter_redacts_and_adds_request_id():
    token = request_id_var.set("rid-1")
    try:
        record = logging.LogRecord("t", logging.INFO, __file__, 1, "user %s", ("asha@example.com",), None)
        record.phone = "+91 98765 43210"
        out = json.loads(JsonFormatter().format(record))
    finally:
        request_id_var.reset(token)
    assert out["msg"] == "user [EMAIL]" and out["phone"] == "[PHONE]" and out["request_id"] == "rid-1"


def test_configure_logging_idempotent():
    configure_logging("DEBUG")
    configure_logging("INFO")
    handlers = [h for h in logging.getLogger().handlers if isinstance(h.formatter, JsonFormatter)]
    assert len(handlers) == 1
