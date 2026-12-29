"""Builds docs/diagrams/deployment.svg/.png - local deployment: Docker Compose (api, postgres, redis) + unpacked extension."""

from svgkit import AI, API, DATA, EXT, EXTERNAL, HEALTH, SITE, WRITE, Canvas, outdir_from_argv

c = Canvas(2800, 1320)
c.text(40, 55, "Local deployment: docker compose (api + postgres + redis) and the extension loaded unpacked in Chrome", 30, "bold")
c.text(40, 92, "Only the api is published, on 127.0.0.1:8000. Postgres and Redis are reachable from the api container only. "
       "Nothing here is deployed to a cloud.", 17, fill="#475569")

# host
c.rect(30, 120, 2200, 1170, "#fafafa", "#94a3b8", 16, None, 2)
c.text(50, 152, "Your computer (macOS or Linux)", 19, "bold", "#334155")

# chrome
c.rect(70, 180, 780, 560, "#f0fdf4", "#16a34a", 14, None, 2)
c.text(90, 212, "Chrome 116+  (extension loaded unpacked from extension/dist)", 17, "bold", "#166534")
c.box(100, 235, 340, 150, "Side panel", ["sidepanel.html + assets/", "React 19 + Zustand", "Job, Fill, Review, Tracker,", "  Settings"], EXT)
c.box(480, 235, 340, 150, "Background SW", ["background.js (classic IIFE)", "ApiClient -> backend URL", "ApprovalService, HealthMonitor", "badge OFF when /readyz fails"], EXT)
c.box(100, 415, 720, 125, "Career-site tab + content.js", [
    "injected on demand with chrome.scripting after your toolbar click (activeTab)",
    "optional host permission https://*/* only if you grant it in Settings",
], SITE)
c.box(100, 565, 720, 155, "Extension storage", [
    "chrome.storage.session (TRUSTED_CONTEXTS): JWT, approval HMAC key, used nonces",
    "chrome.storage.local: settings (backend URL, kill switch), profile copy,",
    "  resume file, submitted job-URL hashes, local application copies",
    "manifest CSP: script-src 'self'; connect-src localhost:8000, https:",
], DATA)

# docker compose
c.rect(900, 200, 1290, 760, "#fff7ed", "#ea580c", 14, "10 6", 2)
c.text(920, 230, "docker compose project 'applyforge'  (private bridge network; docker-compose.yml)", 17, "bold", "#9a3412")
c.box(940, 270, 580, 330, "api  (applyforge-api:local)", [
    "build: backend/Dockerfile (python:3.12-slim)",
    "user app (uid 10001), read_only rootfs, tmpfs /tmp,",
    "  cap_drop ALL, no-new-privileges",
    "starts: alembic upgrade head",
    "  then uvicorn applyforge.main:get_app --factory :8000",
    "env: .env (JWT_SECRET, FERNET_KEY, LLM_*) +",
    "  DATABASE_URL, REDIS_URL set by compose",
    "APP_ENV=prod: /docs off, secrets required",
    "healthcheck: GET /readyz every 10 s",
    "ports: 127.0.0.1:8000 -> 8000 (only published port)",
], API)
c.box(1580, 270, 570, 190, "postgres  (postgres:16-alpine)", [
    "POSTGRES_USER / _PASSWORD / _DB from .env",
    "volume postgres-data:/var/lib/postgresql/data",
    "healthcheck: pg_isready every 5 s",
    "not published to the host",
], DATA)
c.box(1580, 490, 570, 190, "redis  (redis:7-alpine)", [
    "cache only: --maxmemory 256mb, volatile-lru",
    "volume redis-data:/data (snapshot every 5 min)",
    "healthcheck: redis-cli ping every 5 s",
    "down -> api bypasses the cache (still ready)",
], DATA)
c.box(940, 640, 580, 140, "worker  (optional, not in this repo)", [
    "no background jobs exist today: every request is",
    "handled inline by the api. A future worker would",
    "share the same image, network and .env",
], EXTERNAL, dash="8 6")
c.box(1580, 710, 570, 120, "named volumes", ["postgres-data, redis-data", "kept by 'make down'; 'docker compose down -v' deletes"], DATA)
c.box(940, 810, 580, 120, "start order", ["postgres + redis healthy -> api starts", "api healthy after migrations + /readyz 200"], HEALTH)

# without docker / tests
c.box(70, 780, 780, 200, "Without Docker (backend venv)", [
    "cd backend && python -m venv .venv && pip install -r requirements-dev.txt",
    "uvicorn applyforge.main:get_app --factory --port 8000",
    "defaults: SQLite (./applyforge.db, AUTO_CREATE_TABLES=true)",
    "  + in-process cache (REDIS_URL empty), LLM_PROVIDER=stub",
    "set APP_ENV=dev: JWT_SECRET optional (warns), /docs on",
], API)
c.box(70, 1010, 780, 250, "Tests on this machine (no real sites)", [
    "backend: pytest (SQLite + fakeredis); -m integration with",
    "  TEST_DATABASE_URL / TEST_REDIS_URL (throwaway instances)",
    "extension: vitest + jsdom",
    "e2e: e2e/conftest.py serves test-forms/ on 127.0.0.1:<free port>,",
    "  launches Chrome from APPLYFORGE_CHROME, aborts every request",
    "  that is not 127.0.0.1, injects dist-test/engine.iife.js",
    "synthetic people only (Asha Synthetic / Asha Verma, example.com)",
    "CI: .github/workflows/ci.yml runs all three",
], HEALTH)
c.box(900, 1010, 1290, 250, "Data flow and ports", [
    "1 You click the toolbar icon: the side panel opens and activeTab is granted for that tab",
    "2 Side panel -> background (runtime messages) -> content.js in the tab (tabs messages)",
    "3 Background -> http://127.0.0.1:8000/v1/* with Authorization: Bearer <JWT>, 8 s timeout",
    "4 api -> postgres:5432 and redis:6379 on the compose network (service names, not localhost)",
    "5 api -> LLM provider over HTTPS only when LLM_PROVIDER is not 'stub'",
    "6 Career sites are visited by Chrome itself; the api never fetches a job site",
    "Backend URL other than localhost must be https:// (SettingsStore.validBackendUrl)",
    "Remote deployment (TLS, managed Postgres/Redis) is a design note in docs/HLD.md, not built",
], WRITE, line_size=15)

# external
X = 2270
c.box(X, 140, 500, 190, "Career sites (internet)", ["Greenhouse, Lever, Workday, iCIMS,", "LinkedIn, Naukri, any company site",
                                                     "visited by your browser only", "HTTPS, cookies stay in Chrome"], SITE)
c.box(X, 360, 500, 190, "LLM providers (optional)", ["Gemini, OpenAI, Azure OpenAI", "HTTPS from the api container",
                                                     "key: env or your encrypted key", "default LLM_PROVIDER=stub: no calls"], AI)
c.box(X, 580, 500, 170, "GitHub Actions", ["ci.yml: backend, extension, e2e", "release.yml: tag v* -> zipped dist",
                                           "service containers: postgres, redis"], EXTERNAL)
c.box(X, 780, 500, 150, "Chrome Web Store", ["not published", "load unpacked or the release zip"], EXTERNAL, dash="8 6")

# arrows
c.path("M820,330 L872,330 L872,420 L938,420", "flow")
c.label(880, 400, "3", "flow")
c.line(1520, 365, 1578, 365, "flow")
c.label(1527, 355, "4", "flow")
c.line(1520, 545, 1578, 545, "flow")
c.label(1527, 535, "4", "flow")
c.path("M300,180 L300,165 L2250,165 L2250,235 L2268,235", "flow", dash=True)
c.label(1100, 160, "6  Chrome <-> career sites (HTTPS)", "flow")
c.path("M1230,270 L1230,250 L2240,250 L2240,455 L2268,455", "flow", dash=True)
c.label(1700, 245, "5  HTTPS (optional)", "flow")
c.save(outdir_from_argv(), "deployment", 3200)
