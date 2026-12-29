# ApplyForge

ApplyForge is a Chrome extension plus a small backend that fills job application forms from your own profile, shows you
every value, and submits **only after you click Approve for that one application**.

![ApplyForge end to end](docs/diagrams/end-to-end.png)

## Safety model

```
fill from your profile  ->  you review and edit  ->  your Approve click  ->  one guarded submit  ->  verify  ->  track
```

* **Never auto-submits.** The only code that can click a submit button (`SubmitGuard`) needs a one-time approval token
  created by your click. The token is bound to this form's structure and these exact values, expires after 5 minutes and
  works once. Change anything after approving and you approve again.
* **One click, no retries.** If the page shows no confirmation, the application is marked `unverified` and you check it.
* **No CAPTCHA or MFA bypass.** A CAPTCHA on the page blocks Approve and Submit; you complete it yourself.
* **No guessing on sensitive questions.** Work authorization, sponsorship, gender, race/ethnicity, veteran, disability,
  criminal record, declarations, privacy consent and age are filled only from answers you saved yourself.
* **No credentials.** Password, OTP, ID-number and bank/card fields are never read or filled.
* **Least privilege.** The extension works on the tab where you click its icon (`activeTab`); broader access is optional.
* **Kill switch** in Settings turns submitting off entirely.

Details: [docs/SECURITY.md](docs/SECURITY.md).

## Quick start

Needs Docker, Node 22, Python 3.12 and Chrome 116+. Full Mac walk-through: [INSTALL.md](INSTALL.md).

```bash
git clone <your fork> applyforge && cd applyforge
make env                     # .env with random JWT_SECRET, FERNET_KEY, POSTGRES_PASSWORD
make up                      # api on http://127.0.0.1:8000 + postgres + redis
cp backend/seed/candidate_profile.example.json backend/seed/candidate_profile.local.json   # then edit it
make seed EMAIL=you@example.com CREATE=1                                                   # asks for a password
make install-extension build-extension
```
Then open `chrome://extensions`, turn on **Developer mode**, **Load unpacked** → `extension/dist`. Open a job
application, click the ApplyForge icon, sign in under **Settings**, and use **Job → Fill → Review**.

No Docker? `cd backend && python -m venv .venv && . .venv/bin/activate && pip install -r requirements-dev.txt &&
APP_ENV=dev uvicorn applyforge.main:get_app --factory --port 8000` (SQLite + in-process cache).

## Repository map

| Path | What |
|---|---|
| `extension/` | Chrome MV3 extension: `src/sidepanel` (React + Zustand UI), `src/background` (router, API client, approvals, health), `src/content` + `src/core` (page engine, analyzer, autofill handlers, validation, SubmitGuard), `src/adapters` (Greenhouse, Lever, Workday, iCIMS, LinkedIn, Naukri, generic) — [README](extension/README.md) |
| `backend/` | FastAPI API: `applyforge/routers`, `services` (mapper, classifier, answers, tracker, resume parser, jobs), `ai` (LLM providers, guardrails), `alembic/`, `seed/`, `tests/` |
| `test-forms/` | Synthetic replica application forms with fictional companies — [README](test-forms/README.md) |
| `e2e/` | Playwright (Python) tests of the engine on the replicas — [README](e2e/README.md) |
| `docs/` | [Architecture + ADRs](docs/ARCHITECTURE.md), [HLD](docs/HLD.md), [LLD](docs/LLD.md), [API](docs/API_SPEC.md), [Security](docs/SECURITY.md), [Testing](docs/TESTING.md), [Contracts](docs/CONTRACTS.md), [diagrams](docs/diagrams/) |
| `docker-compose.yml`, `.env.example`, `Makefile` | Local stack and developer tasks (`make help`) |
| `.github/workflows/` | `ci.yml` (backend + Postgres/Redis, extension, e2e), `release.yml` (tag → zipped extension) |
| [INSTALL.md](INSTALL.md), [DEVELOPER_GUIDE.md](DEVELOPER_GUIDE.md) | Setup and contributor guide |

## Tests

```bash
make test          # backend pytest + extension typecheck + vitest
make e2e           # Playwright on the synthetic forms (set APPLYFORGE_CHROME)
```
See [docs/TESTING.md](docs/TESTING.md). Tests use synthetic people and fictional companies only. Passing them does not
prove that ApplyForge works on live career sites.

## Status and limits

Version 0.1.0, local use. Not published to the Chrome Web Store and not deployed anywhere. Free-text questions are
drafted by the backend (`/v1/answers`) when it is online and always marked for your review; offline they are left for
you. Cross-origin iframes are not reached.
