# ApplyForge build status

Last updated: 2026-12-29 (end of build session)

## Phases
| Phase | What | State |
|---|---|---|
| 1 | Repository, architecture, contracts (docs/CONTRACTS.md), end-to-end image | done |
| 2 | Candidate profile + backend API (FastAPI, SQLAlchemy, Alembic, auth, rate limit) | done |
| 3 | Extension UI (React + Zustand side panel) and job detection | done |
| 4 | Generic form analyzer + autofill engine (React inputs, selects, radio, checkbox, autocomplete, chips, files) | done |
| 5 | AI field mapping + grounded answer generation (LangGraph, Gemini/OpenAI/Azure/Stub) | done (real LLM keys not run) |
| 6 | Adapters: Greenhouse, Lever, Workday, iCIMS, LinkedIn Easy Apply, Naukri, generic | done on synthetic replicas only |
| 7 | Validation + review + per-application approval (HMAC token) + SubmitGuard | done |
| 8 | Application tracking, duplicate detection, status state machine, audit log | done |
| 9 | Tests (unit, API, integration, browser, real-path) | done |
| 10 | Docker Compose, CI/CD workflows, docs | done (CI never run on GitHub; image build blocked by sandbox TLS proxy) |

## Test results (final run)
- Backend: 416 passed + 4 integration tests passed against real PostgreSQL 16 and Redis 7; coverage 98%; ruff clean; Alembic upgrade/downgrade on Postgres.
- Extension: 353 vitest tests pass; `tsc --noEmit` clean; `dist/`, `dist-test/`, `dist-e2e/` build.
- Browser (Playwright, real Chrome for Testing 161): 131 passed, 1 expected fail (duplicate-on-page detection is not in the contract). Includes `test_extension_real_path.py`: unpacked extension + real backend + synthetic forms, approved submit and refusals.

## Bugs found and fixed during the build
1. Greenhouse adapter claimed Lever pages (score-based detection now).
2. Phone country-code select got the full phone number (new `phone_country_code` key).
3. Numeric "years" questions got decimals; per-skill years were guessed (now whole numbers; per-skill left for review).
4. 3.5 years became 3 years 11 months (now 3 + 6).
5. Location autocomplete missed "Bengaluru / Bangalore" (city-first search, fuzzy match).
6. Key-skill chip inputs reported as skipped.
7. 30/60/90-day notice options were read as "Immediate", so 60 days picked "15 days" (seen in the demo).
8. Company shown as "at Northwind Robotics".
9. Side panel never asked for drafted answers; illegal status changes accepted; retry after a refused submit hit a duplicate 409; override wiped fields; CORS allowed any extension.

## Not tested / limitations
- No live company career site was used. Every adapter is tested only on synthetic replica forms in `test-forms/`.
- No real LLM key was used (providers tested with mocked HTTP; Stub provider in tests).
- Docker image build failed in the sandbox (pip rejects the sandbox proxy certificate); the stack ran with that certificate added in a sandbox-only copy.
- GitHub Actions workflows validated with actionlint but never run on GitHub.
- Opening the side panel by a real toolbar click is not automatable; the e2e build adds a test-only tab hook (compiled out of `dist/`).
- Cross-origin iframes are not reached; activeTab access ends when the tab changes site.
- "Find jobs matching my resume" works on jobs you open or save (match score); there is no job-board crawler.
