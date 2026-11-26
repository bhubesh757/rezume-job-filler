"""Rezume AI service (FastAPI). Same contracts as the Node routes; called only by the Node API.

  GET  /health    no auth; status, provider, model readiness (no secrets)
  POST /classify  {fields:[{id, question, kind, options?}]} -> {provider, mappings:[{id, key, confidence, reason?}]}
  POST /draft     {question, facts, jobDescription?, maxLength?} -> {provider, answer, usedFactIds, warnings}
  POST /tailor    TailoringRequest -> TailoringResponse
  POST /skills    {text, title?} -> {skills:[{name, required, aliases?}], source: "llm"|"local", cachedAt}
  GET  /check     one tiny synthetic provider call (no user data) -> {provider, model, ok, latencyMs, message}

Every route except /health needs the shared secret in `x-ai-service-token` (constant-time compare) when
AI_SERVICE_TOKEN is set; the service refuses to start on a non-loopback HOST without it. Request bodies are never
logged; error bodies use the Node API's {error, message} shape.
"""
from __future__ import annotations

import hmac
import os
import sys
import time
from datetime import datetime, timezone

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from agent.answer_graph import answer_question, build_answer_graph
from agent.llm import ProviderError, create_llm, model_name, provider_name, provider_ready
from agent.skills import extract_skills, extract_with_llm
from agent.tailor_graph import build_tailor_graph, tailor
from ml.model import MODEL_PATH, QuestionModel, get_model

from .schemas import MAX_CLASSIFY_FIELDS, MAX_SKILLS_TEXT, ClassifyRequest, DraftRequest, SkillsRequest, TailoringRequest

TOKEN_HEADER = "x-ai-service-token"
BODY_LIMIT = 750_000
LOOPBACK = {"127.0.0.1", "localhost", "::1"}
TEXTAREA_KEYS = {"summary", "skills"}
KEY_LABELS = {
    "fullName": "full name", "firstName": "first name", "lastName": "last name", "email": "email address", "phone": "phone number",
    "location": "location", "city": "city", "region": "state or region", "country": "country", "postalCode": "postal code",
    "streetAddress": "street address", "website": "website", "linkedin": "LinkedIn profile", "github": "GitHub profile",
    "headline": "headline", "currentTitle": "current job title", "currentEmployer": "current employer",
    "yearsExperience": "years of experience", "school": "school", "degree": "degree", "fieldOfStudy": "field of study",
    "graduationYear": "graduation year", "gpa": "GPA", "skills": "skills", "summary": "summary",
}
INVALID = {
    "/classify": f"Send up to {MAX_CLASSIFY_FIELDS} fields with question text only.",
    "/draft": "Send one question (up to 300 characters) and up to 30 short profile facts.",
    "/tailor": "Check that the profile and job description match the documented request format.",
    "/skills": f"Send the job text (20 to {MAX_SKILLS_TEXT} characters) and an optional title.",
}


def service_token() -> str:
    return (os.environ.get("AI_SERVICE_TOKEN") or "").strip()


def check_startup(host: str | None = None) -> None:
    """Fail closed: a publicly reachable AI service without the shared secret could spend the provider key for anyone."""
    host = host if host is not None else os.environ.get("HOST", "127.0.0.1")
    if host not in LOOPBACK and not service_token():
        sys.stderr.write("Refusing to start: AI_SERVICE_TOKEN must be set when HOST is not a loopback address.\n")
        raise SystemExit(1)


def error(status: int, code: str, message: str) -> JSONResponse:
    return JSONResponse({"error": code, "message": message}, status_code=status)


def create_app(model: QuestionModel | None = None, answer_graph=None, tailor_graph=None, skills_llm_factory=None) -> FastAPI:
    check_startup()
    app = FastAPI(title="Rezume AI service", docs_url=None, redoc_url=None, openapi_url=None)
    state = {"model": model, "answer_graph": answer_graph, "tailor_graph": tailor_graph}
    llm_for_skills = skills_llm_factory or create_llm

    def get_question_model() -> QuestionModel:
        if state["model"] is None:
            state["model"] = get_model()
        return state["model"]

    def get_answer_graph():
        if state["answer_graph"] is None:
            state["answer_graph"] = build_answer_graph(model=get_question_model())
        return state["answer_graph"]

    def get_tailor_graph():
        if state["tailor_graph"] is None:
            state["tailor_graph"] = build_tailor_graph()
        return state["tailor_graph"]

    @app.middleware("http")
    async def gate(request: Request, call_next):
        path = request.url.path.rstrip("/") or "/"
        if request.method == "POST":
            length = request.headers.get("content-length")
            if length and length.isdigit() and int(length) > BODY_LIMIT:
                return error(413, "payload_too_large", "The request body is too large.")
        if path != "/health":
            expected = service_token()
            provided = request.headers.get(TOKEN_HEADER, "")
            if expected and not hmac.compare_digest(provided.encode(), expected.encode()):
                return error(401, "unauthorized", "Missing or incorrect AI service token.")
        try:
            return await call_next(request)
        except Exception:  # noqa: BLE001 - never echo request text or stack traces
            return error(500, "internal_error", "The AI service could not complete this request.")

    @app.exception_handler(RequestValidationError)
    async def invalid(request: Request, exc: RequestValidationError):
        if any(e.get("type") == "json_invalid" for e in exc.errors()):
            return error(400, "invalid_request", "The request body is missing or is not valid JSON.")
        return error(400, "invalid_request", INVALID.get(request.url.path.rstrip("/"), "The request body is not valid."))

    @app.exception_handler(StarletteHTTPException)
    async def http_error(request: Request, exc: StarletteHTTPException):
        if exc.status_code == 404:
            return error(404, "not_found", "No AI service route exists at this path.")
        if exc.status_code == 405:
            return error(405, "method_not_allowed", "This method is not allowed on this path.")
        return error(exc.status_code, "invalid_request", "The request could not be processed.")

    @app.exception_handler(ProviderError)
    async def provider_error(_request: Request, exc: ProviderError):
        return error(503, "provider_unavailable", str(exc))

    @app.get("/health")
    def health():
        try:
            meta = get_question_model().meta
            ml = {"loaded": True, "samples": meta.get("samples"),
                  "macroF1": {"key": meta.get("metrics", {}).get("key", {}).get("macro_f1"), "class": meta.get("metrics", {}).get("class", {}).get("macro_f1")}}
        except Exception:  # noqa: BLE001
            ml = {"loaded": False, "path": MODEL_PATH.name}
        return {"status": "ok", "service": "rezume-ai", "provider": provider_name(), "model": model_name(), "aiReady": provider_ready(),
                "accessRequired": bool(service_token()), "ml": ml}

    @app.get("/check")
    def check():
        provider, model = provider_name(), model_name()
        if provider == "mock":
            return {"provider": provider, "model": "mock", "ok": True, "latencyMs": 0, "message": "Mock provider: no AI calls are made."}
        started = time.monotonic()
        try:
            result = create_llm().complete_json("Reply with JSON only.", 'Return {"ok": true}.', 0, 15.0)
            ok = isinstance(result, dict) and result.get("ok") is True
            message = f"{provider.capitalize()} answered correctly." if ok else f"{provider.capitalize()} answered, but not with the expected JSON."
        except ProviderError as exc:
            ok, message = False, str(exc)
        return {"provider": provider, "model": model, "ok": ok, "latencyMs": int((time.monotonic() - started) * 1000), "message": message}

    @app.post("/classify")
    def classify(body: ClassifyRequest):
        m = get_question_model()
        questions = [f.question for f in body.fields]
        keys = m.predict_keys(questions)
        classes = m.predict_classes(questions, [f.kind for f in body.fields])
        mappings = []
        for field, key, cls in zip(body.fields, keys, classes):
            # Only "normal" questions may map to a profile fact; sensitive/EEO/declarations/secrets never do.
            if cls.qclass != "normal" or not key.key:
                continue
            if field.kind == "textarea" and key.key not in TEXTAREA_KEYS:
                continue
            confidence = round(min(0.85, key.confidence), 3)  # never high enough to auto-select (same cap as Node)
            if confidence < 0.5 or any(mp["id"] == field.id for mp in mappings):
                continue
            mappings.append({"id": field.id, "key": key.key, "confidence": confidence, "reason": f"Question wording looks like your {KEY_LABELS[key.key]}"})
        return {"provider": "ml", "mappings": mappings}

    @app.post("/draft")
    def draft(body: DraftRequest):
        result = answer_question(
            body.question,
            [f.model_dump() for f in body.facts],
            job_description=body.jobDescription or "",
            max_length=body.maxLength,
            saved_answers=[s.model_dump() for s in body.savedAnswers or []],
            graph=get_answer_graph(),
        )
        return {"provider": result.get("provider") or provider_name(), "answer": result.get("answer", ""),
                "usedFactIds": result.get("used_fact_ids", []), "warnings": result.get("warnings", [])}

    @app.post("/skills")
    def skills_route(body: SkillsRequest):
        cached_at = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
        # mock: deterministic local extraction, no LLM. Otherwise the LLM's list is validated against the text.
        if provider_name() == "mock" and skills_llm_factory is None:
            return {"skills": extract_skills(body.text, body.title), "source": "local", "cachedAt": cached_at}
        skills = extract_with_llm(body.text, body.title, llm_for_skills())
        if skills is None:
            raise ProviderError("The AI provider returned an invalid response shape.")
        return {"skills": skills, "source": "llm", "cachedAt": cached_at}

    @app.post("/tailor")
    def tailor_route(body: TailoringRequest):
        try:
            result = tailor(body.model_dump(exclude_none=True), graph=get_tailor_graph())
        except ValueError as exc:
            raise ProviderError("The AI provider returned an invalid response shape.") from exc
        return result["response"]

    return app


app = create_app()
