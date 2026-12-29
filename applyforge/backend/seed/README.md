# ApplyForge backend seed data

`candidate_profile.example.json` is a **synthetic** person ("Asha Verma", example.com addresses, 90000 phone
range). It exists for demos and tests only. Never put real data in the example file.

## Load your own profile

1. Copy the example: `cp seed/candidate_profile.example.json seed/candidate_profile.local.json`
   (`*.local.json` is in `backend/.gitignore`, so your real data never reaches git).
2. Edit `candidate_profile.local.json` with your details. `explicit_answers` may only contain the SENSITIVE keys
   (`work_authorization`, `requires_sponsorship`, `gender`, `race_ethnicity`, `veteran_status`, `disability_status`,
   `criminal_record`, `legal_declaration`, `privacy_consent`, `age_over_18`). Those are filled **only** from what you
   write here; the backend never guesses them or sends them to an LLM.
3. Load it (uses `DATABASE_URL` from `.env`):

```bash
cd backend
SEED_PASSWORD='choose-a-strong-password' python -m applyforge.seed --email you@example.com --create
# later updates (user exists):
python -m applyforge.seed --email you@example.com --file seed/candidate_profile.local.json
```

Expected output: `profile loaded for user <id>`. Exit code 2 = file missing, 1 = validation / user error.

You can also edit the profile through the extension UI (`PUT /v1/profile`).
