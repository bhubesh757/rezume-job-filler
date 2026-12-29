from datetime import UTC, datetime

import pytest
from sqlalchemy import select

from applyforge.db import Database
from applyforge.models import AuditLog, User
from applyforge.schemas import ApplicationIn
from applyforge.services.applications import (
    ApplicationTracker,
    ApprovalRequired,
    DuplicateApplication,
    DuplicateApplicationDetector,
)
from applyforge.services.audit import AuditLogWriter

URL = "https://jobs.lever.co/contoso/abc?lever-source=LinkedIn&utm_source=x"


@pytest.fixture
async def session(tmp_path):
    db = Database(f"sqlite+aiosqlite:///{tmp_path}/a.db")
    await db.create_all()
    async with db.sessionmaker() as s:
        s.add_all(
            [User(id="u1", email="a@example.com", password_hash="x"), User(id="u2", email="b@example.com", password_hash="x")]
        )
        await s.commit()
        yield s
    await db.dispose()


def tracker(session):
    return ApplicationTracker(session, AuditLogWriter(session, "req-1"))


async def test_create_and_duplicate_detected_across_url_variants(session):
    t = tracker(session)
    first = await t.create(
        "u1", ApplicationIn(job_url=URL, company="Contoso", status="submitted", approved_at=datetime.now(UTC))
    )
    assert not first.overridden and first.application.attempt == 1
    with pytest.raises(DuplicateApplication) as dup:
        await t.create("u1", ApplicationIn(job_url="https://JOBS.lever.co/contoso/abc/", status="draft"))
    assert dup.value.existing_id == first.application.id
    other_user = await t.create("u2", ApplicationIn(job_url=URL))
    assert other_user.application.id != first.application.id


async def test_override_reopens_same_row(session):
    t = tracker(session)
    first = await t.create("u1", ApplicationIn(job_url=URL, status="unverified", approved_at=datetime.now(UTC)))
    again = await t.create("u1", ApplicationIn(job_url=URL, status="filled", override_duplicate=True))
    assert again.overridden and again.application.id == first.application.id
    assert again.application.attempt == 2 and again.application.status == "filled"
    actions = (await session.scalars(select(AuditLog.action))).all()
    assert "application.override_duplicate" in actions


async def test_submitted_requires_approval(session):
    t = tracker(session)
    with pytest.raises(ApprovalRequired):
        await t.create("u1", ApplicationIn(job_url=URL, status="submitted"))
    app = (await t.create("u1", ApplicationIn(job_url=URL, status="filled"))).application
    with pytest.raises(ApprovalRequired):
        await t.set_status(app, "submitted")
    other = ApplicationIn(job_url="https://jobs.lever.co/contoso/other", status="submitted", approved_at=datetime.now(UTC))
    ok = await t.create("u1", other)
    assert ok.application.status == "submitted"


async def test_list_filter_and_get_scoped_to_user(session):
    t = tracker(session)
    a = (await t.create("u1", ApplicationIn(job_url="https://x.example/1", status="draft"))).application
    await t.create("u1", ApplicationIn(job_url="https://x.example/2", status="filled"))
    assert len(await t.list("u1")) == 2
    assert [x.id for x in await t.list("u1", "draft")] == [a.id]
    assert await t.get("u2", a.id) is None
    updated = await t.set_status(a, "withdrawn")
    assert updated.status == "withdrawn"
    assert await DuplicateApplicationDetector(session).find("u1", "https://x.example/1") is not None


async def test_audit_details_are_redacted(session):
    writer = AuditLogWriter(session, "r" * 100)
    entry = writer.record("test", "u1", details={"note": "mail asha@example.com"})
    await session.commit()
    assert entry.details == {"note": "mail [EMAIL]"} and len(entry.request_id) == 64


# ---------- state machine (gap 2) ----------

from applyforge.services.applications import ALLOWED_TRANSITIONS, IllegalTransition  # noqa: E402

LEGAL = [
    ("draft", "filled"),
    ("draft", "approved"),
    ("filled", "approved"),
    ("filled", "draft"),
    ("approved", "submitted"),
    ("approved", "unverified"),
    ("approved", "failed"),
    ("approved", "filled"),
    ("unverified", "submitted"),
    ("unverified", "failed"),
    ("failed", "draft"),
]
ALL = ["draft", "filled", "approved", "submitted", "unverified", "failed", "withdrawn"]


async def _row(t, status, url="https://x.example/sm"):
    approved_at = datetime.now(UTC) if status in {"approved", "submitted", "unverified", "failed", "withdrawn"} else None
    app = (await t.create("u1", ApplicationIn(job_url=url, status="draft"))).application
    app.status, app.approved_at = status, approved_at
    await t.session.commit()
    return app


@pytest.mark.parametrize(("src", "dst"), LEGAL + [(s, "withdrawn") for s in ALL if s != "withdrawn"])
async def test_legal_transitions(session, src, dst):
    t = tracker(session)
    app = await _row(t, src)
    out = await t.set_status(app, dst)
    assert out.status == dst


@pytest.mark.parametrize(
    ("src", "dst"),
    [
        (s, d)
        for s in ALL
        for d in ALL
        if s != d and d != "withdrawn" and (s, d) not in LEGAL and not (d == "submitted" and s in {"draft", "filled"})
    ],
)
async def test_illegal_transitions_raise(session, src, dst):
    t = tracker(session)
    app = await _row(t, src)
    with pytest.raises(IllegalTransition) as err:
        await t.set_status(app, dst)
    assert err.value.current == src and err.value.target == dst
    assert (await t.get("u1", app.id)).status == src


def test_transition_table_matches_spec():
    assert ALLOWED_TRANSITIONS["withdrawn"] == frozenset()
    assert ALLOWED_TRANSITIONS["submitted"] == frozenset({"withdrawn"})
    assert all("withdrawn" in v for k, v in ALLOWED_TRANSITIONS.items() if k != "withdrawn")


async def test_same_status_is_a_no_op(session):
    t = tracker(session)
    app = await _row(t, "filled")
    assert (await t.set_status(app, "filled")).status == "filled"


async def test_approval_stamped_on_approve_and_cleared_on_draft_or_filled(session):
    t = tracker(session)
    app = await _row(t, "filled")
    assert app.approved_at is None
    app = await t.set_status(app, "approved")
    assert app.approved_at is not None
    app = await t.set_status(app, "failed")
    app = await t.set_status(app, "draft")  # retry: the old approval no longer counts
    assert app.approved_at is None
    with pytest.raises(ApprovalRequired):
        await t.set_status(app, "submitted")


# ---------- reuse of non-submitted rows (gap 3) and partial override (gap 4) ----------


@pytest.mark.parametrize("previous", ["draft", "filled", "approved", "failed", "withdrawn"])
async def test_post_reuses_a_non_submitted_row(session, previous):
    t = tracker(session)
    app = await _row(t, previous, URL)
    again = await t.create(
        "u1", ApplicationIn(job_url=URL, status="approved", approved_at=datetime.now(UTC), form_fingerprint="fp-2")
    )
    assert again.application.id == app.id and not again.overridden
    assert again.application.status == "approved" and again.application.form_fingerprint == "fp-2"
    assert again.application.attempt == (2 if previous in {"failed", "withdrawn"} else 1)
    actions = (await session.scalars(select(AuditLog.action))).all()
    assert "application.update" in actions


@pytest.mark.parametrize("previous", ["submitted", "unverified"])
async def test_post_on_submitted_or_unverified_is_a_duplicate(session, previous):
    t = tracker(session)
    app = await _row(t, previous, URL)
    with pytest.raises(DuplicateApplication) as dup:
        await t.create("u1", ApplicationIn(job_url=URL, status="approved", approved_at=datetime.now(UTC)))
    assert dup.value.existing_id == app.id


async def test_override_keeps_omitted_fields(session):
    t = tracker(session)
    first = await t.create(
        "u1",
        ApplicationIn(
            job_url=URL, company="Contoso", title="SRE", platform="lever", form_fingerprint="fp-1",
            status="approved", approved_at=datetime.now(UTC),
        ),
    )
    await t.set_status(first.application, "submitted")
    again = await t.create("u1", ApplicationIn(job_url=URL, status="draft", override_duplicate=True))
    app = again.application
    assert again.overridden and app.attempt == 2 and app.status == "draft"
    assert (app.company, app.title, app.platform, app.form_fingerprint) == ("Contoso", "SRE", "lever", "fp-1")
    again = await t.create("u1", ApplicationIn(job_url=URL, status="draft", company="Contoso Ltd"))
    assert again.application.company == "Contoso Ltd" and again.application.title == "SRE"


async def test_create_approved_without_timestamp_is_stamped(session):
    t = tracker(session)
    app = (await t.create("u1", ApplicationIn(job_url=URL, status="approved"))).application
    assert app.approved_at is not None


async def test_insert_race_on_an_open_row_updates_it(session, monkeypatch):
    t = tracker(session)
    app = await _row(t, "filled", URL)
    real_find = t.detector.find
    calls = {"n": 0}

    async def miss_once(user_id, job_url):
        calls["n"] += 1
        return None if calls["n"] == 1 else await real_find(user_id, job_url)

    monkeypatch.setattr(t.detector, "find", miss_once)
    out = await t.create("u1", ApplicationIn(job_url=URL, status="approved", approved_at=datetime.now(UTC)))
    assert out.application.id == app.id and out.application.status == "approved"
