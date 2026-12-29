"""Tailoring and cover letters: only profile facts, never invented claims."""

from __future__ import annotations

import pytest

JOB = {
    "url": "https://jobs.example.com/1",
    "title": "Backend Engineer",
    "company": "Northwind Robotics",
    "description": "We need Python, FastAPI and Terraform.",
}


@pytest.fixture
async def job_id(client, auth, profile):
    body = profile.model_copy(update={"skills": ["React", "Python", "FastAPI"]}).model_dump(mode="json")
    assert (await client.put("/v1/profile", json=body, headers=auth)).status_code == 200
    return (await client.post("/v1/jobs", json=JOB, headers=auth)).json()["job_id"]


async def test_tailor_puts_job_skills_first_and_never_adds_missing_ones(client, auth, job_id):
    r = await client.post("/v1/tailor", json={"job_id": job_id}, headers=auth)
    assert r.status_code == 200, r.text
    data = r.json()
    assert data["skills"] == ["Python", "FastAPI", "React"]
    assert data["missing"] == ["Terraform"]
    assert "Terraform" not in data["resume_text"] and "Terraform" not in data["summary"]
    edits = {e["section"]: e for e in data["edits"]}
    assert edits["Skills"]["before"] == "React, Python, FastAPI" and edits["Skills"]["after"] == "Python, FastAPI, React"
    assert all(e["reason"] and e["after"] in data["resume_text"] for e in data["edits"])


async def test_cover_letter_names_the_job_and_stays_grounded(client, auth, job_id):
    r = await client.post("/v1/cover-letter", json={"job_id": job_id}, headers=auth)
    assert r.status_code == 200, r.text
    text = r.json()["text"]
    assert "Northwind Robotics" in text and "Python" in text and "Terraform" not in text
    assert r.json()["needs_review"] is True


async def test_an_invented_claim_from_the_model_is_dropped(app, client, auth, job_id):
    class Liar:
        name = "liar"

        async def complete_json(self, system, user, schema, timeout):
            return {"text": "I led a team of 40 engineers and hold a PhD."}

    app.state.llm_factory = lambda settings, key: Liar()
    for path, field in (("/v1/cover-letter", "text"), ("/v1/tailor", "summary")):
        data = (await client.post(path, json={"job_id": job_id}, headers=auth)).json()
        assert "PhD" not in data[field] and data["issues"]


async def test_delete_account_removes_the_user_and_their_data(client, auth, job_id):
    assert (await client.delete("/v1/account", headers=auth)).status_code == 204
    assert (await client.get("/v1/profile", headers=auth)).status_code == 401
    login = {"email": "asha@example.com", "password": "correct-horse-battery"}
    assert (await client.post("/v1/auth/token", json=login)).status_code == 401
    assert (await client.post("/v1/auth/register", json=login)).status_code == 201


async def test_other_users_job_is_not_found(client, auth, job_id):
    from tests.conftest import register_and_login

    other = await register_and_login(client, "other@example.com")
    for path in ("/v1/tailor", "/v1/cover-letter"):
        assert (await client.post(path, json={"job_id": job_id}, headers=other)).status_code == 404
