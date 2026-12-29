# Install ApplyForge on a Mac

Takes about 15 minutes. Everything runs on your machine; the API listens on `127.0.0.1:8000` only.

## 0. Prerequisites

| Tool | Check | Install |
|---|---|---|
| Git | `git --version` | Xcode command line tools: `xcode-select --install` |
| Docker Desktop (option A) | `docker compose version` → v2.x | docker.com, then start Docker Desktop |
| Python 3.12 (option B, and for tests) | `python3 --version` → 3.12.x | `brew install python@3.12` |
| Node.js 22 | `node --version` → v22.x | `brew install node@22` |
| Google Chrome 116+ | `chrome://version` | google.com/chrome |

## 1. Clone

```bash
git clone <your fork or local path> applyforge
cd applyforge
```

## 2. Start the backend

### Option A — Docker Compose (Postgres + Redis + API)

```bash
make env       # writes .env with random JWT_SECRET, FERNET_KEY, POSTGRES_PASSWORD (chmod 600); never commit it
make up        # docker compose up -d --build
docker compose ps
curl -s http://127.0.0.1:8000/readyz
```
Expected: three services `healthy`, and
`{"status":"ready","checks":{"database":"ok","cache":"ok","cache_backend":"redis"}}`.
The api container runs `alembic upgrade head` before it starts. Logs: `make logs`. Stop: `make down` (data is kept in
the `postgres-data` volume).

LLM (optional): the default `LLM_PROVIDER=stub` needs no key. To use a provider, set `LLM_PROVIDER=gemini` (or `openai`,
`azure`) and its key in `.env`, then `make up` again.

### Option B — Python virtualenv (SQLite, no Docker)

```bash
cd backend
python3.12 -m venv .venv
. .venv/bin/activate
pip install -r requirements-dev.txt
cp .env.example .env        # backend/.env: APP_ENV=dev, SQLite, empty REDIS_URL
uvicorn applyforge.main:get_app --factory --host 127.0.0.1 --port 8000
```
In `dev`, a missing `JWT_SECRET` uses an insecure development secret and logs a warning; set one anyway
(`python -c "import secrets;print(secrets.token_urlsafe(48))"`). Tables are created automatically
(`AUTO_CREATE_TABLES=true`); `alembic upgrade head` also works. API docs: http://127.0.0.1:8000/docs.

## 3. Your profile (stays out of git)

```bash
cp backend/seed/candidate_profile.example.json backend/seed/candidate_profile.local.json
open -e backend/seed/candidate_profile.local.json      # edit with your details
```
`*.local.json` is git-ignored. `explicit_answers` may contain only the sensitive keys (`work_authorization`,
`requires_sponsorship`, `gender`, `race_ethnicity`, `veteran_status`, `disability_status`, `criminal_record`,
`legal_declaration`, `privacy_consent`, `age_over_18`). Those questions are filled **only** from what you write there;
leave a key out and ApplyForge leaves that question for you.

Create your user and load the profile:

```bash
# Option A (Docker): prompts for a password (8+ characters), or set SEED_PASSWORD in your shell first
make seed EMAIL=you@example.com CREATE=1
# later updates
make seed EMAIL=you@example.com

# Option B (venv), from backend/ with .venv active
python -m applyforge.seed --email you@example.com --create
python -m applyforge.seed --email you@example.com --file seed/candidate_profile.local.json
```
Expected: `profile loaded for user <id>`. Exit code 2 = file missing, 1 = validation or user error.

## 4. Build the extension

```bash
cd extension
npm ci
npm run build          # -> extension/dist
```
Expected: `built extension -> dist/ (load unpacked from this folder)`. (`make install-extension build-extension` does the
same plus the Playwright test bundle.)

## 5. Load it in Chrome

1. Open `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. **Load unpacked** → choose the `extension/dist` folder.
4. Pin ApplyForge from the puzzle-piece menu.
5. Copy the extension's **ID** from its card and put it in `.env` as `CORS_EXTENSION_IDS=<id>` (comma-separate several),
   then restart the backend. The API's CORS list names extensions by id only; nothing else in the extension needs it.

The toolbar badge shows `OFF` (red) when the backend's `/readyz` cannot be reached; it is checked every 60 s.

## 6. Sign in and configure

Open any web page, click the ApplyForge icon (the side panel opens), go to **Settings**:

1. **Backend URL**: `http://localhost:8000` (default). Other hosts must use `https://`.
2. **Sign in** with the email and password from step 3.
3. **Import profile**: paste the contents of `candidate_profile.local.json`. It is saved in the extension too, so
   mapping still works (rules only) when the backend is down.
4. **Resume**: choose your PDF/DOCX; it is attached to resume upload fields.
5. **Kill switch**: tick it to make submitting impossible (useful for dry runs).
6. Optional: **Allow ApplyForge on job sites (optional)** grants `https://*/*` so ApplyForge keeps access after a page
   navigates to another site.

## 7. First fill

Try it on the synthetic forms first (nothing leaves your machine):

```bash
cd test-forms && python3 -m http.server 8765 --bind 127.0.0.1
# open http://127.0.0.1:8765/greenhouse/apply.html
```

1. Click the ApplyForge icon on the form tab.
2. **Job** → *Read this page*: platform, job title, company, and a match score if signed in.
3. **Fill** → *Map fields*: each row shows the value, its source (profile / explicit / rule / template / llm / none) and
   confidence. Rows needing review are highlighted; empty sensitive questions are yours to answer. Edit anything — your
   edit becomes your explicit answer.
4. *Fill the page*, then check the page itself. For multi-step forms use *Next step* and map + fill again.
5. **Review** → *Re-check the page*. Approve stays disabled while required fields are empty, the page shows validation
   errors, a CAPTCHA is present, the job looks like a duplicate (confirm the warning to continue), or the kill switch is on.
6. **Approve & submit this application**. Result: *Submitted and confirmed*, *Submitted, not confirmed: check the page*,
   or *Not submitted: <reason>*.
7. **Tracker** lists the application and its status.

On real sites: you are responsible for what you submit. Review every field; ApplyForge never solves CAPTCHAs or signs
in for you.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `make up`: "required variable JWT_SECRET is missing" | run `make env` (or fill `.env`) |
| api container restarts, log says `JWT_SECRET must be set ...` | `APP_ENV=prod` needs a 32+ char `JWT_SECRET` and a `FERNET_KEY` |
| Badge `OFF` | backend not running or wrong Backend URL; `curl http://127.0.0.1:8000/readyz` |
| "ApplyForge can't read this tab" | click the toolbar icon on that tab again (grants `activeTab`), or allow the site in Settings |
| Mapping says offline | sign in again (tokens last `JWT_TTL_SECONDS`, 1 h by default) |
| Port 8000 in use | stop the other service, or change the published port in `docker-compose.yml` and the Backend URL |
