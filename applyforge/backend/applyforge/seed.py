"""Load a candidate profile JSON for a user.

    python -m applyforge.seed --email you@example.com [--file seed/candidate_profile.local.json] [--create]

--create registers the user if missing; the password is read from SEED_PASSWORD or prompted (never an argument).
"""

from __future__ import annotations

import argparse
import asyncio
import getpass
import json
import os
import sys
from pathlib import Path

from pydantic import ValidationError
from sqlalchemy import select

from .config import Settings, get_settings
from .db import Database
from .models import User
from .schemas import CandidateProfile, Credentials
from .security import hash_password
from .services.profile_repo import CandidateProfileRepository

DEFAULT_FILE = Path(__file__).resolve().parent.parent / "seed" / "candidate_profile.local.json"


async def seed(email: str, profile: CandidateProfile, create: bool, password: str | None, settings: Settings) -> str:
    db = Database(settings.database_url)
    try:
        if settings.auto_create_tables:
            await db.create_all()
        async with db.sessionmaker() as session:
            user = await session.scalar(select(User).where(User.email == email.lower()))
            if user is None:
                if not create:
                    raise LookupError(f"no user {email}; pass --create to register it")
                if not password or len(password) < 8:
                    raise ValueError("password must be at least 8 characters")
                Credentials(email=email, password=password)  # same rules as sign-in
                user = User(email=email.lower(), password_hash=hash_password(password))
                session.add(user)
                await session.commit()
            await CandidateProfileRepository(session).put(user.id, profile)
            return user.id
    finally:
        await db.dispose()


def main(argv: list[str] | None = None, settings: Settings | None = None) -> int:
    parser = argparse.ArgumentParser(prog="applyforge.seed", description=__doc__.splitlines()[0])
    parser.add_argument("--email", required=True)
    parser.add_argument("--file", type=Path, default=DEFAULT_FILE)
    parser.add_argument("--create", action="store_true", help="register the user if it does not exist")
    args = parser.parse_args(argv)
    if not args.file.exists():
        print(f"profile file not found: {args.file} (copy seed/candidate_profile.example.json)", file=sys.stderr)
        return 2
    password = os.environ.get("SEED_PASSWORD")
    if args.create and not password and sys.stdin.isatty():  # pragma: no cover - interactive
        password = getpass.getpass("password for new user: ")
    try:
        profile = CandidateProfile.model_validate(json.loads(args.file.read_text(encoding="utf-8")))
        user_id = asyncio.run(seed(args.email, profile, args.create, password, settings or get_settings()))
    except (LookupError, ValueError, ValidationError, json.JSONDecodeError) as error:
        print(f"seed failed: {error}", file=sys.stderr)
        return 1
    print(f"profile loaded for user {user_id}")
    return 0


def cli() -> None:  # pragma: no cover
    sys.exit(main())


if __name__ == "__main__":  # pragma: no cover
    cli()
