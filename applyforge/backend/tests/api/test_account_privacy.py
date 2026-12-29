"""Sign-out really ends a token, refresh rotates it, and resumes can be listed and deleted."""

from __future__ import annotations

from tests.conftest import register_and_login


async def test_logout_ends_the_token(client, auth):
    assert (await client.post("/v1/auth/logout", headers=auth)).status_code == 204
    assert (await client.get("/v1/profile", headers=auth)).status_code == 401


async def test_refresh_gives_a_new_token_and_retires_the_old(client, auth):
    r = await client.post("/v1/auth/refresh", headers=auth)
    assert r.status_code == 200
    fresh = {"Authorization": f"Bearer {r.json()['access_token']}"}
    assert (await client.get("/v1/profile", headers=fresh)).status_code == 200
    assert (await client.get("/v1/profile", headers=auth)).status_code == 401


async def test_resumes_are_listed_and_deleted_by_their_owner_only(client, auth):
    body = {"text": "Python developer", "filename": "cv.txt"}
    resume_id = (await client.post("/v1/resumes", json=body, headers=auth)).json()["resume_id"]
    assert [r["filename"] for r in (await client.get("/v1/resumes", headers=auth)).json()] == ["cv.txt"]
    other = await register_and_login(client, "other@example.com")
    assert (await client.delete(f"/v1/resumes/{resume_id}", headers=other)).status_code == 404
    assert (await client.delete(f"/v1/resumes/{resume_id}", headers=auth)).status_code == 204
    assert (await client.get("/v1/resumes", headers=auth)).json() == []
