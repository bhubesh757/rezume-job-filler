# ApplyForge developer guide

Read first: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) (overview + ADRs), [docs/CONTRACTS.md](docs/CONTRACTS.md)
(shared shapes — the source of truth for backend, extension and tests), [docs/LLD.md](docs/LLD.md) (classes).

## Setup

```bash
make install          # backend/.venv + requirements-dev, extension npm ci, Playwright for e2e
make test             # backend pytest, extension typecheck + vitest
make build-extension  # extension/dist + extension/dist-test/engine.iife.js
make e2e              # Playwright on test-forms/ (APPLYFORGE_CHROME = path to Chrome/Chromium)
make lint             # ruff + tsc
```
Backend integration tests need throwaway Postgres/Redis: see [docs/TESTING.md](docs/TESTING.md#backend-integration-real-postgres--redis).

## Coding rules

1. **Safety rules are not optional.**
   * Only `extension/src/core/SubmitGuard.ts` may call `pointerClick(..., { allowSubmit: true })`; no module calls
     `form.submit()` or `requestSubmit()`. `extension/tests/safety.test.ts` enforces this.
   * Never fill a sensitive key unless `source === "explicit"`; keep the three checks (backend mapper,
     `enforceMappingRules`, `AutofillEngine`).
   * Never add CAPTCHA solving, MFA bypass, credential reading, or retries around submit.
   * `nextStep()` must refuse submit-like buttons.
2. **Contracts first.** A change to field keys, descriptors, mappings, endpoints or the test hook starts in
   `docs/CONTRACTS.md`, then backend (`fieldkeys.py`, `schemas.py`), then extension (`shared/types.ts`), then tests.
3. **Synthetic data only** in code, tests, fixtures and docs (`Asha Verma`, `Asha Synthetic`, `example.com`). Real
   profiles live in `backend/seed/*.local.json` (git-ignored). Never commit `.env`.
4. **Rules before LLM.** New behaviour should work with `LLM_PROVIDER=stub`. LLM output is data (JSON), never an action;
   cap its confidence so it is reviewed.
5. **Backend style**: Python 3.12, async SQLAlchemy sessions via `Depends(get_session)`, pydantic models with size limits
   in `schemas.py`, `ruff` config in `backend/pyproject.toml` (line length 130). Write an `AuditLogWriter.record(...)`
   for state changes; details are redacted, but pass counts/ids, not values. Raise `HTTPException` with short
   `detail` strings; never echo input values.
6. **Extension style**: strict TypeScript, one class per file in `src/core`, constructor-injected dependencies (store,
   clock, fetch) so code runs in jsdom; no `chrome.*` calls outside `background/`, `content/index.ts`,
   `core/storage.ts` and the side panel's Settings screen. Keep the manifest's permissions as they are; adding one needs
   an ADR entry in `docs/ARCHITECTURE.md` and a note in `docs/SECURITY.md`.
7. **Tests with every change**: unit test for the logic, API test for an endpoint, a replica + e2e test for page
   behaviour. Commits must leave `make test` green.

## How to add an adapter (new ATS / job portal)

Example: a fictional "Acme ATS" on `jobs.acmeats.example`.

1. **Extension adapter** — `extension/src/adapters/acme.ts`:
   ```ts
   import type { FieldKey } from "../shared/types";
   import { BaseAdapter, type Marker } from "./base";

   export class AcmeAdapter extends BaseAdapter {
     readonly platform = "acme" as const;
     override readonly fieldHints: Readonly<Record<string, FieldKey>> = {
       "candidate.firstname": "first_name", "candidate.lastname": "last_name", "candidate.cv": "resume_file",
     };
     protected override selectors = { title: ".job-title", company: ".company-name", location: ".job-location", description: ".job-body" };
     protected readonly hosts = /(^|\.)acmeats\.example$/;
     protected readonly markers: readonly Marker[] = [["form#acme-apply", 6], [".acme-job-header", 4]];
     // override nextButton / submitButton / confirmation / formRoot only if the BaseAdapter defaults miss
   }
   ```
   `fieldHints` keys are the lowercased `name`, `id` or `data-automation-id`. Hints beat label rules, so keep them exact.
2. Add `"acme"` to the `Platform` union in `extension/src/shared/types.ts`, export the class from
   `extension/src/adapters/index.ts`, and add an instance to the default list in
   `extension/src/core/CompanyAdapterRegistry.ts` (before `GenericAdapter`; order decides ties).
3. **Backend** — add `"acme": {"hosts": ["acmeats.example"], "name_style": "...", "multi_step": False}` to `ADAPTERS` in
   `backend/applyforge/services/adapters.py`. If the platform uses unusual names, extend the rules in
   `services/field_classifier.py` (and mirror them in `extension/src/core/FieldClassifier.ts`).
4. **Replica form** — `test-forms/acme/index.html` (job page) and `apply.html` with a fictional company, the synthetic
   banner, `<meta name="af-platform" content="acme">`, and `../_shared/mock-ats.js` for the mock submit and `?captcha=1`.
   Imitate structure only; copy no CSS, text or branding.
5. **Tests** — `extension/tests/adapters.test.ts` (detect, jobInfo, buttons, confirmation), `e2e/test_acme.py` modelled
   on `e2e/test_lever.py` (detect, analyze, fill in DOM + `window.__afState`, sensitive fields empty, submit guard), add
   `"acme"` to `PLATFORMS` in `e2e/conftest.py` and to the single-page list in `e2e/test_submit_guard.py` if it fits.
6. Update the platform lists in `README.md`, `docs/HLD.md` and `test-forms/README.md`.

## How to add a field key end to end

Example: `pronouns` (non-sensitive, from the profile).

1. `docs/CONTRACTS.md` — add the key to the right group (and to `CandidateProfile` if it needs a new profile field).
2. Backend:
   * `backend/applyforge/fieldkeys.py`: add it to the group tuple (`IDENTITY_KEYS` …) **and** to the `FieldKey` Literal.
     If it is sensitive, add it to `SENSITIVE_KEYS` and `SensitiveKey` instead (then it is only ever filled from
     `explicit_answers`).
   * `backend/applyforge/schemas.py`: new `CandidateProfile` attribute with a size limit.
   * `backend/applyforge/services/field_classifier.py`: a `(key, regex)` entry in `RULES` at the right priority.
   * `backend/applyforge/services/mapper.py`: return the value in `profile_value()`; add option matching in `_choose()`
     if it is a choice field. For free text add it to `FREE_TEXT_KEYS` (answers come from `/v1/answers`).
   * Tests: `tests/unit/test_field_classifier.py`, `tests/unit/test_mapper.py`, and an API case.
3. Extension:
   * `extension/src/shared/types.ts`: add to the key group, the `FieldKey` union and `CandidateProfile`.
   * `extension/src/core/FieldClassifier.ts`: matching `RULES` entry (same priority as the backend).
   * `extension/src/core/LocalFieldMapper.ts`: value in `valueFor()`; `extension/src/background/router.ts`
     `validateProfile()` so imports keep the field.
   * Adapter `fieldHints` where a platform uses a fixed name for it.
   * Tests: `tests/classifier.test.ts`, `tests/mapper.test.ts`.
4. `backend/seed/candidate_profile.example.json` (synthetic value) and the e2e `SYNTHETIC_PROFILE` if replicas use it.
5. No migration is needed for profile fields (the profile is one JSON column). New tables/columns need an Alembic
   revision: `cd backend && alembic revision -m "..."` then edit `alembic/versions/`, and test upgrade + downgrade.

## How to add an LLM provider

Example: a fictional "Foo" provider with a JSON chat API.

1. `backend/applyforge/ai/llm.py`:
   ```python
   class FooProvider(_HTTPProvider):
       name = "foo"

       async def complete_json(self, system: str, user: str, schema: dict[str, Any], timeout: float) -> dict[str, Any]:
           data = await self._post(
               "https://api.foo.example/v1/chat",
               {"Authorization": f"Bearer {self._api_key}"},       # _HTTPProvider keeps _api_key, model, _transport
               {"model": self.model, "system": system, "input": user, "response_format": "json"},
               timeout,
           )
           return parse_json_object(data.get("output_text", ""))
   ```
   `_HTTPProvider._post` already maps timeouts, transport errors, 429, HTTP >= 400 and non-JSON bodies to `LLMError`.
   Rules: every failure (HTTP error, timeout, refusal, non-JSON) must raise `LLMError` with a user-safe message (no
   request text, no provider body); never log or `repr` the key; accept the `transport` argument so tests can use
   `httpx.MockTransport`.
2. `build_provider()`: add `if provider == "foo": return FooProvider(api_key or env(settings.foo_api_key), settings.foo_model, transport)`.
3. `backend/applyforge/config.py`: add `"foo"` to the `llm_provider` Literal and `foo_api_key: SecretStr | None`,
   `foo_model: str`.
4. `backend/applyforge/schemas.py`: add `"foo"` to `LLMKeyIn.provider` so users can store their own key.
5. `backend/.env.example` and the root `.env.example`: `FOO_API_KEY=`, `FOO_MODEL=`.
6. Tests in `backend/tests/unit/test_llm.py`: success, HTTP error, timeout and non-JSON output with `httpx.MockTransport`;
   check that the key never appears in errors or `repr`.
7. Docs: `docs/HLD.md` (service 13), `docs/SECURITY.md` if data handling differs.

The mapper and answer generator need no change: they only see `LLMProvider.complete_json`.

## Running pieces by hand

```bash
# backend with auto-reload (SQLite)
cd backend && . .venv/bin/activate && APP_ENV=dev uvicorn applyforge.main:get_app --factory --reload --port 8000
# synthetic forms
cd test-forms && python3 -m http.server 8765 --bind 127.0.0.1
# re-render diagrams (pip install cairosvg)
python3 docs/diagrams/src/build_all.py
```

## Releases

Bump `version` in `extension/public/manifest.json`, `extension/package.json`, `backend/applyforge/__init__.py`
(`__version__`) and `backend/pyproject.toml`; tag `vX.Y.Z`; `.github/workflows/release.yml` builds, tests and attaches
`applyforge-extension-vX.Y.Z.zip` (+ `.sha256`) to a GitHub release.
