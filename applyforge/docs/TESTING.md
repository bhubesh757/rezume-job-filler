# ApplyForge — Testing

**Synthetic data only.** Every test uses made-up people ("Asha Verma", "Asha Synthetic", `example.com` addresses,
`+91 90000 …` numbers) and fictional companies on replica forms in `test-forms/`. No test contacts a real career site,
a real LLM provider or a real person's data. The Playwright context aborts every request that is not to `127.0.0.1`.

## 1. Test pyramid

| Layer | Suite | Count | Runs against | Speed |
|---|---|---|---|---|
| Unit (backend) | `backend/tests/unit/` | 371 | pure Python, fakes | seconds |
| API (backend) | `backend/tests/api/` | 45 | FastAPI app in-process (`httpx.ASGITransport`), SQLite file per test, fakeredis, `StubProvider` | seconds |
| Integration (backend) | `backend/tests/integration/` (`-m integration`) | 4 | **real PostgreSQL + Redis** (Alembic upgrade/downgrade, Redis TTLs, rate limits) | seconds |
| Unit + component (extension) | `extension/tests/*.test.ts(x)` | 353 | vitest + jsdom, @testing-library/react, fake `chrome`/fetch/storage | seconds |
| Browser end to end | `e2e/test_*.py` | 132 (131 pass, 1 expected fail) | real Chrome (Playwright) + `extension/dist-test/engine.iife.js` on the synthetic forms; one test loads `extension/dist` unpacked; `test_extension_real_path.py` loads `extension/dist-e2e` with the real backend | ~1–2 min |
| Manual smoke | §4 | — | Docker Compose stack | minutes |

Backend total: 420 (416 pass in-process; the 4 integration tests pass against real PostgreSQL 16 + Redis). All suites together: 905. Coverage (backend): 98%.

What each layer is for:

* **Backend unit**: classifier rules and blocked fields, option matching (notice periods, CTC ranges, city aliases),
  mapper value shaping and the `needs_review` rule, answer graph paths (refuse/direct/draft/guard/fallback), guardrails,
  resume parsing, URL canonicalisation, duplicate/approval rules in `ApplicationTracker`, cache bypass, rate limiter,
  JWT/scrypt/Fernet/redaction, settings validation, seed CLI and migrations, LLM providers via `httpx.MockTransport`.
* **Backend API**: every endpoint's status codes, auth, 409/422 paths, user isolation, limits, request id, metrics.
* **Backend integration**: the same app on Postgres (JSONB, unique constraints, migrations) and Redis (TTL, invalidate,
  `INCR` windows).
* **Extension**: classifier and local mapper, analyzer (shadow DOM, iframes, groups), every handler, validation,
  adapters, approval token (expiry, replay, tamper, fingerprint/values change), `SubmitGuard`, router (sensitive
  re-check, offline fallback, duplicate flow), storage, store reducers, side-panel screens, and `safety.test.ts`
  (only `SubmitGuard` may click a submit control; no `form.submit()`/`requestSubmit` elsewhere).
* **E2E**: per platform (Greenhouse, Lever, Workday, iCIMS, LinkedIn Easy Apply, Naukri, generic React form, edge cases):
  detect + job info, analyze, fill (checked in the DOM **and** in the page's own state via `window.__afState`), selects,
  radio/checkbox groups, autocomplete, file upload, multi-step Next (never Submit), sensitive fields left empty and
  flagged, honeypots/disabled/shadow DOM; `test_submit_guard.py`: refused without/with a bogus token, accepted with a
  token and verified, single use, void after a value change, blocked by CAPTCHA.
* **E2E, real extension path** (`e2e/test_extension_real_path.py`): starts the real FastAPI backend (uvicorn on a free
  `127.0.0.1` port, SQLite in a temp dir, `LLM_PROVIDER=stub`, a test `JWT_SECRET`, `CORS_EXTENSION_IDS` = the unpacked
  extension's id), registers a synthetic user and stores `backend/seed/candidate_profile.example.json` as its profile.
  It loads `extension/dist-e2e` unpacked (persistent context, `--headless=new`), opens the synthetic Greenhouse and
  Workday forms, and drives the side panel page: on Greenhouse through its buttons (Read this page → Map the form →
  drafted "AI" answer shown for review → Fill the page → Review & approve → Approve), on Workday through the same runtime
  messages the panel sends (detect, map, fill, next per step, review, approveAndSubmit). It asserts the values on the
  page, sensitive questions left empty unless explicit, a forged/empty token refused by the content script, the kill
  switch, one confirmed submit, the backend row `submitted` with `approved_at`, and the duplicate refusal afterwards.
  It also asserts that the e2e seam and the `127.0.0.1/*` permission are not in `extension/dist`.

  Test-only seam (e2e build only, `npm run build:e2e`, compiled out of `dist/` through `__AF_E2E__`): the manifest adds
  `http://127.0.0.1/*` (+ `connect-src http://127.0.0.1:*`) so `chrome.scripting` can inject without the toolbar
  gesture, and `sidepanel.html?tabId=N` pins the panel's target tab (a panel opened in a tab would otherwise target
  itself).

## 2. How to run each suite

From the repo root; `make help` lists the shortcuts.

### Backend (unit + API)
```bash
cd backend
python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements-dev.txt
python -m ruff check .
python -m pytest -q                       # integration tests are skipped without TEST_* variables
python -m pytest -q --cov=applyforge      # with coverage
```
Shortcut: `make install-backend test-backend`.

### Backend integration (real Postgres + Redis)
Use throwaway instances: the test migrates the database with Alembic and downgrades it afterwards, and flushes the Redis DB.
```bash
docker run -d --rm --name af-it-pg -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=applyforge_test -p 127.0.0.1:5440:5432 postgres:16-alpine
docker run -d --rm --name af-it-redis -p 127.0.0.1:6390:6379 redis:7-alpine
cd backend
TEST_DATABASE_URL=postgresql+psycopg://postgres:postgres@127.0.0.1:5440/applyforge_test \
TEST_REDIS_URL=redis://127.0.0.1:6390/0 python -m pytest -m integration -q
docker rm -f af-it-pg af-it-redis
```
Shortcut: `make test-integration` (with the two variables exported). In CI the `backend` job sets both variables against
service containers, so the full `pytest` run there includes these tests, followed by an `alembic upgrade head →
downgrade base → upgrade head` cycle.

### Extension
```bash
cd extension
npm ci
npm run typecheck        # tsc --noEmit, strict
npm test                 # vitest run (jsdom)
npm run build            # dist/ (load unpacked)
npm run build:test       # dist-test/engine.iife.js (window.ApplyForge for Playwright)
npm run build:e2e        # dist-e2e/ (test-only build for e2e/test_extension_real_path.py)
```
Shortcut: `make install-extension test-extension build-extension`.

### End to end (Playwright, Python)
```bash
(cd extension && npm run build:all && npm run build:e2e)   # dist/ + dist-test/engine.iife.js + dist-e2e/
pip install "pytest>=8" "playwright>=1.45"
python -m playwright install chromium               # or use any Chrome/Chromium you have
export APPLYFORGE_CHROME="$(python -c 'from playwright.sync_api import sync_playwright as s; p=s().start(); print(p.chromium.executable_path); p.stop()')"
python -m pytest e2e -q
```
`e2e/conftest.py` reads `APPLYFORGE_CHROME` (default `/opt/cft/chrome-linux64/chrome`), launches it with
`--no-sandbox`, serves `test-forms/` on `127.0.0.1:<free port>`, and prints a pass/fail/skip table per platform. If
`engine.iife.js` is missing the engine tests are skipped with that reason; if `extension/dist/manifest.json` is missing
the extension-load test is skipped; without `extension/dist-e2e/manifest.json` the real-path tests are skipped (they also
need the backend's Python dependencies: `pip install -r backend/requirements.txt`). On macOS point `APPLYFORGE_CHROME` at
`/Applications/Google Chrome.app/Contents/MacOS/Google Chrome` or at Playwright's Chromium.

Shortcut: `make e2e`.

### Everything as CI runs it
`.github/workflows/ci.yml`: `backend` (ruff, pytest with Postgres + Redis services, migration cycle) · `extension`
(npm ci, typecheck, vitest, build, build:test, uploads `extension-dist`) · `e2e` (downloads the builds, installs
Playwright Chromium, sets `APPLYFORGE_CHROME`, runs `pytest e2e`).

## 3. What runs against real services

| Real thing | Where |
|---|---|
| PostgreSQL 16 | backend integration tests, CI `backend` job, Docker Compose smoke |
| Redis 7 | backend integration tests, CI `backend` job, Docker Compose smoke |
| Chrome / Chromium | e2e suite (engine on synthetic forms; `dist/` loaded unpacked with `--headless=new`) |
| Alembic migrations | integration tests and CI (upgrade/downgrade), compose start-up (`alembic upgrade head`) |

Everything else uses fakes: SQLite + fakeredis for API tests, `StubProvider` for LLM calls, `httpx.MockTransport` for
provider HTTP shapes, jsdom for the extension.

## 4. Manual smoke test (Docker Compose)

```bash
make env && make up
curl -s http://127.0.0.1:8000/readyz      # {"status":"ready","checks":{"database":"ok","cache":"ok","cache_backend":"redis"}}
```
Then walk the endpoints in [API_SPEC.md](API_SPEC.md) with the synthetic profile. Stopping Redis
(`docker compose stop redis`) must leave `/readyz` at 200 with `"cache": "degraded"` and requests working.

## 5. What is NOT tested

| Not tested | Why / risk |
|---|---|
| Live company sites (real Greenhouse, Lever, Workday, iCIMS, LinkedIn, Naukri pages) | Legal and ethical: tests must never submit real applications. The replicas imitate public structure only; **green tests do not prove live sites work**, and live markup changes will break adapters silently. |
| Real LLM providers with real keys (Gemini, OpenAI, Azure OpenAI) | Cost, secrets, non-determinism. Request/response shapes are tested with mocked HTTP; output quality, latency and refusals are not. |
| Chrome Web Store packaging, review and auto-update | Not published; the release workflow only zips `dist/`. |
| The real toolbar gesture → `activeTab` grant | Needs a human click. Everything after it (panel → background → `chrome.scripting` injection → content script → backend → submit) is covered by `test_extension_real_path.py`, which uses the e2e build's `127.0.0.1` host access instead of the gesture. |
| Cross-origin iframes, CAPTCHA/MFA flows on real sites | Out of scope by design (never solved). |
| Load, soak and multi-instance behaviour | Capacity numbers in [HLD.md](HLD.md) are estimates. |
| Browsers other than Chrome/Chromium 116+ | MV3 side panel APIs. |
| Accessibility audit of the side panel, i18n | Not done. |
| Security testing beyond unit tests (pen test, fuzzing, dependency CVE gate) | Not done. |
